/**
 * Neural Style Studio (designer's UI) — checks that every screen is wired to real
 * functionality. Style inference is real (TransformerNet ONNX in the worker); Django
 * endpoints are mocked here so the suite runs without the Python backend (the full
 * live-Django run is in docs/GP2_SETUP.md).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const FIX = join(__dirname, "fixtures");

/** The app ships no pictures, so tests draw their own. */
async function picture(page: Page, colors: string[], width = 320, height = 240) {
  const url = await page.evaluate(([cs, w, h]) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const x = c.getContext("2d")!;
    for (let i = 0; i < 60; i++) {
      x.fillStyle = cs[i % cs.length]!;
      x.fillRect((i * 47) % 300, (i * 31) % 220, 60, 40);
    }
    return c.toDataURL("image/png");
  }, [colors, width, height] as const);
  return { name: "picture.png", mimeType: "image/png", buffer: Buffer.from(url.split(",")[1]!, "base64") };
}

async function uploadPhoto(page: Page) {
  await page.setInputFiles("#fi", await picture(page, ["#c0392b", "#2980b9", "#f1c40f"]));
}

async function mockDjango(page: Page) {
  let polls = 0;
  await page.route("**/accounts/login/", (r) =>
    r.fulfill({ json: { access: "a.b.c", refresh: "d.e.f" } }),
  );
  // signing in loads the gallery; a test can override this with its own works
  await page.route("**/api/v2/gallery/**", (r) =>
    r.fulfill({ json: { works: [], stats: { works: 0, views: 0, favorites: 0, used_bytes: 0, quota_bytes: 1 } } }),
  );
  await page.route("**/accounts/google/", (r) => r.fulfill({ json: { client_id: "" } }));
  await page.route("**/accounts/register/", (r) => r.fulfill({ status: 201, json: { username: "x" } }));
  await page.route("**/accounts/forgot-password/", (r) =>
    r.fulfill({ json: { message: "If that email is registered you will receive a reset link." } }),
  );
  await page.route("**/accounts/reset-password/", async (r) => {
    const body = r.request().postDataJSON() as { uid: string; token: string; password: string };
    expect(body).toMatchObject({ uid: "MQ", token: "tok-123" });
    await r.fulfill({ json: { message: "Password updated." } });
  });
  await page.route("**/style_transfer/webcam-styles/", (r) => r.fulfill({ json: { styles: [] } }));
  await page.route("**/style_transfer/webcam-video/", async (r) => {
    expect(r.request().postData()).toContain('name="style"');
    await r.fulfill({ json: { job_id: "job-1", status: "queued", execution_mode: "thread" } });
  });
  await page.route("**/api/v2/adain/video/", async (r) => {
    const body = r.request().postData() ?? "";
    expect(body).toContain('name="style"');
    expect(body).toContain('name="alpha"');
    await r.fulfill({ status: 202, json: { job_id: "job-1", status: "queued", execution_mode: "thread", style: "custom" } });
  });
  await page.route("**/style_transfer/video-status/job-1/", (r) => {
    polls++;
    return r.fulfill({
      json:
        polls < 2
          ? { status: "processing", progress: 50, video_url: null, error: null }
          : { status: "completed", progress: 100, video_url: "/media/output/video-job-1.webm", error: null },
    });
  });
  await page.route("**/style_transfer/video-cancel/**", (r) => r.fulfill({ json: { status: "cancelling" } }));
  await page.route("**/media/output/video-job-1.webm", (r) =>
    r.fulfill({ contentType: "video/webm", body: readFileSync(join(FIX, "styled.webm")) }),
  );
}

test.describe("Neural Style Studio", () => {
  test.beforeEach(async ({ page }) => {
    await mockDjango(page);
  });

  test("landing renders and sign-in goes through the accounts API", async ({ page }) => {
    await page.goto("/");
    await page.locator("#cta").click();
    await page.fill("#af input[type=email]", "irein.ogunsan@neu.edu.tr");
    await page.fill("#af input[type=password]", "Starry-Night-2026");
    await page.locator("#sb").click();
    await expect(page).toHaveURL(/#\/image/);
    await expect(page.locator("header a[aria-label=Profile]")).toHaveText("IO");
  });

  test("image transfer runs the real style model in the worker", async ({ page }) => {
    await page.goto("/#/image");
    await uploadPhoto(page);
    await expect(page.locator("#tg")).toHaveText(/^Botanical · \d+ ms · (WASM|WEBGPU|WEBGL)$/, { timeout: 90_000 });
    expect(await page.getAttribute("#sImg", "src")).toMatch(/^data:image\/jpeg;base64,/);

    await page.locator("#scards .sc[data-k=wave]").click();
    await expect(page.locator("#tg")).toHaveText(/^Great Wave · \d+ ms/, { timeout: 90_000 });
  });

  test("webcam stylizes the camera feed live", async ({ page }) => {
    await page.goto("/#/webcam");
    await expect(page.locator("#cs")).toHaveText(/Camera active|demo feed/, { timeout: 20_000 });
    await page.locator(".ws[data-k=starry]").click();
    await expect(page.locator("#fpsb")).toHaveText(/^\d+ FPS · (WASM|WEBGPU|WEBGL)$/, { timeout: 90_000 });
    await page.locator("#modeLive").click();
    await expect(page.locator("#latency")).toHaveText(/^\d+ms$/, { timeout: 10_000 });
  });

  test("live stream mode falls back to in-browser styling when the server is unreachable", async ({ page }) => {
    await page.routeWebSocket("**/ws/live/**", (ws) => ws.close({ code: 1011, reason: "down" }));
    await page.goto("/#/webcam");
    await expect(page.locator("#cs")).toHaveText(/Camera active|demo feed/, { timeout: 20_000 });
    await page.locator(".ws[data-k=starry]").click();
    await page.locator("#modeLive").click();
    await expect(page.locator("#tm")).toContainText("styling in your browser instead", { timeout: 15_000 });
    await expect(page.locator("#liveBanner")).toBeVisible();
    await expect(page.locator("#fpsb")).toHaveText(/^\d+ FPS · (WASM|WEBGPU|WEBGL)$/, { timeout: 90_000 });
    await expect(page.locator("#latency")).toHaveText(/^\d+ms$/, { timeout: 10_000 });
  });

  test("video upload submits a backend job, tracks progress, plays the result and downloads it", async ({ page }) => {
    await page.goto("/#/video-upload");
    await page.setInputFiles("#vuFile", join(FIX, "clip.mp4"));
    await page.locator("#scards .sc[data-k=cyber]").click(); // painting starts by itself; this restarts it
    await expect(page.locator("#vuStatus")).toHaveText("Complete", { timeout: 30_000 });
    await expect
      .poll(() => page.evaluate(() => document.querySelector<HTMLVideoElement>("#vuResultArea video")?.readyState ?? 0))
      .toBeGreaterThanOrEqual(2);

    // the file that gets saved is the styled video itself, not a page or an empty file
    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#vuDl").click()]);
    expect(download.suggestedFilename()).toBe("stylized-cyber.webm");
    expect(readFileSync(await download.path())).toEqual(readFileSync(join(FIX, "styled.webm")));
  });

  test("custom style (AdaIN) applies any uploaded painting in the browser", async ({ page }) => {
    await page.goto("/#/image");
    await page.locator("#tabAdaIN").click();
    await uploadPhoto(page); // while the preset model is still loading
    await page.setInputFiles("#fiStyle", await picture(page, ["#1abc9c", "#8e44ad", "#ecf0f1"]));
    await expect(page.locator("#tg")).toHaveText(/^Custom style · \d+ ms · (WASM|WEBGPU|WEBGL)$/, { timeout: 120_000 });
    expect(await page.getAttribute("#sImg", "src")).toMatch(/^data:image\/jpeg;base64,/);
  });

  test("video upload can use a custom style image (AdaIN job)", async ({ page }) => {
    await page.goto("/#/video-upload");
    await page.setInputFiles("#vuFile", join(FIX, "clip.mp4"));
    await page.locator("#vuTabCustom").click();
    await page.setInputFiles("#vuStyleFile", await picture(page, ["#1abc9c", "#8e44ad"]));
    await expect(page.locator("#vuStatus")).toHaveText("Complete", { timeout: 30_000 });
    await expect(page.locator("#vuResultStyle")).toHaveText("Custom (AdaIN)");
  });

  test("without painting models on the server, the video is painted in the browser and never uploaded", async ({ page }) => {
    test.setTimeout(240_000);
    let uploads = 0;
    // what the free hosted backend (ENABLE_ML=false) answers
    await page.route("**/style_transfer/**", (r) => {
      if (r.request().method() === "POST") uploads++;
      return r.fulfill({ status: 404, contentType: "text/html", body: "<h1>Not Found</h1>" });
    });
    await page.goto("/#/video-upload");
    await page.setInputFiles("#vuFile", join(FIX, "clip.mp4"));
    await expect(page.locator("#vuStatus")).toHaveText("Complete", { timeout: 200_000 });
    await expect(page.locator("#vuWhere")).toHaveText("In your browser");
    const video = page.locator("#vuResultArea video");
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2);
    expect(await video.evaluate((v: HTMLVideoElement) => v.duration)).toBeCloseTo(2, 0); // same length as the clip
    // the picture really changed, and it isn't blank
    const spread = await video.evaluate((v: HTMLVideoElement) => {
      const c = document.createElement("canvas");
      [c.width, c.height] = [v.videoWidth, v.videoHeight];
      const x = c.getContext("2d")!;
      x.drawImage(v, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      return new Set(Array.from({ length: 400 }, (_, i) => d[i * 4 * Math.floor(d.length / 1600)]! >> 4)).size;
    });
    expect(spread).toBeGreaterThan(4);
    expect(uploads).toBe(0);
  });

  test("video trim sends only the chosen seconds and the painted clip comes back from Sessions", async ({ page }) => {
    const bodies: string[] = [];
    await page.route("**/style_transfer/webcam-video/", async (r) => {
      bodies.push(r.request().postData() ?? "");
      await r.fulfill({ json: { job_id: "job-1", status: "queued", execution_mode: "thread" } });
    });
    await page.goto("/#/video-upload");
    await page.setInputFiles("#vuFile", join(FIX, "clip.mp4"));
    await expect(page.locator("#trLbl")).toContainText("whole video", { timeout: 15_000 });
    await expect.poll(() => bodies.length).toBeGreaterThanOrEqual(1); // started without a button
    expect(bodies[0]).not.toContain('name="start"');
    await page.evaluate(() => {
      const s = document.querySelector<HTMLInputElement>("#trS")!;
      s.value = "250";
      s.dispatchEvent(new Event("input"));
      s.dispatchEvent(new Event("change"));
    });
    await expect.poll(() => bodies.length).toBeGreaterThanOrEqual(2);
    expect(bodies.at(-1)).toContain('name="start"');
    await expect(page.locator("#vuStatus")).toHaveText("Complete", { timeout: 30_000 });
    await page.locator("#vuClear").click();
    await page.locator("#vuSessBtn").click();
    await page.locator(".sess").first().click(); // the whole card continues the session
    await expect(page.locator("#vuResultArea video")).toHaveCount(1, { timeout: 15_000 });
    await expect(page.locator("#trLbl")).not.toContainText("whole video");
  });

  test("painting starts without a button and a tall photo is not cropped", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/#/image");
    await expect(page.locator("#go")).toHaveCount(0);
    await page.setInputFiles("#fi", await picture(page, ["#c0392b", "#2980b9"], 300, 900)); // tall photo
    await expect(page.locator("#tg")).toHaveText(/ms ·/, { timeout: 90_000 });
    // (frame sizes come from Tailwind classes, which this offline suite doesn't load; the shape is set in JS)
    const [b, fit] = await Promise.all([".cmp-wrap", "#fit"].map((q) => page.locator(q).boundingBox()));
    expect(fit!.height).toBeLessThanOrEqual(b!.height + 1);
    expect(fit!.width).toBeLessThanOrEqual(b!.width + 1);
    expect(fit!.width / fit!.height).toBeCloseTo(300 / 900, 1);
  });

  test("forgot + reset password use the Django reset flow", async ({ page }) => {
    await page.goto("/#/forgot");
    await page.fill("#fgEmail", "irein@neu.edu.tr");
    await page.locator("#fgForm button[type=submit]").click();
    await expect(page.locator("#fgMsg")).toContainText("reset link is on its way");
    await page.goto("/#/reset?uid=MQ&token=tok-123"); // the link from the email
    await page.fill("#rp1", "Brand-New-Pass-1");
    await page.fill("#rp2", "Brand-New-Pass-1");
    await page.locator("#rsForm button[type=submit]").click();
    await expect(page).toHaveURL(/#\/image/, { timeout: 10_000 });
  });

  test("logging in for a board returns to it, and nowhere else", async ({ page }) => {
    for (const [next, lands] of [["/boards", /\/boards$/], ["https://evil.example/boards", /#\/image$/], ["//evil.example", /#\/image$/]] as const) {
      await page.goto("about:blank");
      await page.goto(`/#/login?next=${encodeURIComponent(next)}`);
      await page.locator("#af input[type=email]").fill("irein@neu.edu.tr");
      await page.locator("#af input[type=password]").fill("starry-night-1");
      await page.locator("#sb").click();
      await expect(page, next).toHaveURL(lands);
      await page.evaluate(() => localStorage.clear());
    }
  });

  test("a title with code in it is shown as text, never run", async ({ page }) => {
    const attack = (n: number) => `<img src=x onerror="window.hacked=${n}">`;
    const work = {
      id: 9, title: attack(1), kind: "image", style: "wave", media_url: `/x.png"><img src=x onerror="window.hacked=2">`, poster_url: null,
      duration: "", likes: 0, views: 1, liked: false, created_at: new Date().toISOString(), client_id: attack(3), share_token: null, owner: { name: attack(4) },
    };
    await page.route("**/api/v2/share/evil/", (r) => r.fulfill({ json: work }));
    await page.goto("/#/share/evil");
    await expect(page.locator("main h1")).toHaveText(work.title);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined();
  });

  test("signed-in gallery comes from the server and shares a public link", async ({ page, browser }) => {
    const work = {
      id: 7, title: "Golden Gate — Starry Night", kind: "image", style: "starry", media_url: "/media/gallery/7/a.jpg",
      poster_url: null, duration: "", likes: 2, views: 5, liked: false, created_at: "2026-10-27T08:00:00Z",
      client_id: "abc", share_token: null, size_bytes: 120000, shared: false, owner: { name: "Irein" },
    };
    const stats = { works: 1, views: 5, favorites: 0, used_bytes: 120000, quota_bytes: 1073741824 };
    await page.addInitScript(() =>
      localStorage.setItem("ns.session", JSON.stringify({ email: "irein@neu.edu.tr", access: "a.b.c", refresh: "d.e.f" })),
    );
    await page.route("**/api/v2/gallery/?*", (r) => r.fulfill({ json: { works: [work], stats } }));
    await page.route("**/api/v2/gallery/", (r) => r.fulfill({ json: { works: [work], stats } }));
    let liked = false;
    await page.route("**/api/v2/gallery/7/like/", (r) => {
      liked = true;
      return r.fulfill({ json: { liked: true, likes: 3 } });
    });
    await page.route("**/api/v2/gallery/7/share/", (r) =>
      r.fulfill({ json: { token: "tok123", url: "x", page_url: "y" } }),
    );
    await page.route("**/media/gallery/7/a.jpg", (r) => r.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }));

    await page.goto("/#/gallery");
    await expect(page.locator("#gag article")).toHaveCount(1); // demo works are not shown to signed-in users
    await expect(page.locator("#gag h3")).toHaveText("Golden Gate — Starry Night");
    await expect(page.getByText("117 KB of 1.0 GB used")).toBeVisible();

    await page.locator("#gag .lk").click();
    await expect.poll(() => liked).toBe(true);

    await page.locator("#gag .ga[data-c=share]").click();
    await expect(page.locator("#shareUrl")).toHaveValue(/\/s\/tok123\/$/);

    const anon = await browser.newPage();
    await anon.route("**/api/v2/share/tok123/", (r) => r.fulfill({ json: { ...work, views: 6 } }));
    await anon.route("**/media/gallery/7/a.jpg", (r) => r.fulfill({ contentType: "image/svg+xml", body: "<svg xmlns='http://www.w3.org/2000/svg'/>" }));
    await anon.goto("/#/share/tok123");
    await expect(anon.locator("main h1")).toHaveText("Golden Gate — Starry Night", { timeout: 10_000 });
    await expect(anon.locator("main .btn-accent.rounded-full").first()).toHaveText("I");
    await anon.close();
  });

  test("a removed share link says so", async ({ page }) => {
    await page.route("**/api/v2/share/gone/", (r) => r.fulfill({ status: 404, json: { detail: "Not found." } }));
    await page.goto("/#/share/gone");
    await expect(page.locator("main h1")).toHaveText("This link is no longer available", { timeout: 10_000 });
  });

  test("guests are asked to log in before saving, and have no profile", async ({ page }) => {
    await page.goto("/#/image");
    await uploadPhoto(page);
    await page.locator("#svBtn").click();
    await expect(page.locator("#af")).toBeVisible();
    await page.locator("#x").click();
    await expect(page.locator("#sgBtn")).toHaveCount(0); // the finished painting only offers Save
    await page.goto("/#/gallery");
    await expect(page.locator("main h1")).toHaveText("Guest");
    await expect(page.locator("#loginBtn")).toBeVisible();
  });

  test("the studio keeps its styling and icons without internet", async ({ page }) => {
    const outside: string[] = [];
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) => {
      outside.push(new URL(r.request().url()).host);
      return r.abort();
    });
    await page.goto("/");
    await expect(page.locator("header").first()).toHaveCSS("display", "flex"); // plain HTML would be "block"
    const loaded = await page.evaluate(async () => {
      await document.fonts.ready;
      return ["Outfit", "Material Symbols Outlined"].map((f) => [...document.fonts].some((x) => x.family.includes(f) && x.status === "loaded"));
    });
    expect(loaded).toEqual([true, true]);
    expect(outside).toEqual([]);
    await page.screenshot({ path: "test-results/offline.png" });
  });

  test("Board in the menu leads to the boards page", async ({ page }) => {
    await page.goto("/#/image");
    await page.getByRole("link", { name: "Board", exact: true }).first().click();
    await expect(page).toHaveURL(/\/boards$/);
    await expect(page.getByRole("button", { name: "New board" })).toBeVisible();
  });

  test("webcam clips can be saved to the gallery, after signing in", async ({ page }) => {
    let saved = "";
    await page.route("**/api/v2/gallery/", (r) => {
      if (r.request().method() !== "POST") return r.fallback();
      saved = r.request().postDataBuffer()!.toString("latin1");
      return r.fulfill({ status: 201, json: { id: 1, title: "Clip", kind: "webcam", style: "wave", media_url: "/m.webm", likes: 0, views: 0, liked: false, created_at: new Date().toISOString(), client_id: "c" } });
    });
    await page.goto("/#/webcam");
    await expect(page.locator("#cs")).toHaveText(/Camera active|demo feed/, { timeout: 20_000 });
    await page.locator("#recBtn").click();
    await page.waitForTimeout(1500);
    await page.locator("#recBtn").click();
    await page.getByRole("button", { name: "Save to gallery" }).first().click({ force: true });
    await expect(page.locator("#af")).toBeVisible(); // guests sign in first
    expect(saved).toBe("");
    await page.locator("#af input[type=email]").fill("irein@neu.edu.tr");
    await page.locator("#af input[type=password]").fill("any-value");
    await page.locator("#sb").click();
    await expect.poll(() => saved.includes('name="kind"') && saved.includes("webcam")).toBe(true);
  });

  test("an unsaved result can be got back from Sessions", async ({ page }) => {
    await page.goto("/#/image");
    await uploadPhoto(page);
    await expect(page.locator("#tg")).toHaveText(/ms ·/, { timeout: 90_000 });
    await page.reload();
    await page.locator("#sessBtn").click();
    await page.locator(".sess .sa[data-c=open]").first().click();
    await expect(page.locator("#tg")).toHaveText(/ms ·/, { timeout: 90_000 });
    await expect(page.locator("#srcImg")).toBeVisible();
  });

  test("signed-in users stay in the studio until they log out", async ({ page }) => {
    await page.route("**/api/v2/gallery/**", (r) =>
      r.fulfill({ json: { works: [], stats: { works: 0, views: 0, favorites: 0, used_bytes: 0, quota_bytes: 1 } } }),
    );
    await page.goto("/");
    await page.evaluate(() =>
      localStorage.setItem("ns.session", JSON.stringify({ email: "irein@neu.edu.tr", access: "a.b.c", refresh: "d.e.f" })),
    );
    await page.reload();
    await expect(page).toHaveURL(/#\/image/);
    await page.locator("header a[aria-label='Neural Style studio']").click();
    await expect(page).toHaveURL(/#\/image/);
    page.on("dialog", (d) => d.accept());
    await page.goto("/#/gallery");
    await page.locator("#logoutBtn").click();
    await expect(page.locator("#cta")).toBeVisible();
  });
});
