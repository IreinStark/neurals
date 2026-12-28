/**
 * Board pictures (T3.2), styling an area (T4.3) and saving the board, in real browsers with the
 * real sync server and style models.
 */
import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";

type Node = { id: string; type: string; x: number; y: number; width: number; height: number; src?: string; styleId?: string; sourceNodeIds?: string[] };
const room = () => `feat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const nodes = (page: Page) => page.evaluate(() => (window as unknown as { __board: { nodes: () => Node[] } }).__board.nodes());

async function openBoard(browser: Browser, id: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(`/board/${id}?debug=1`);
  await expect(page.getByTestId("connection-status")).toContainText("Live", { timeout: 15_000 });
  return page;
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  const box = (await page.getByTestId("board-canvas").boundingBox())!;
  await page.mouse.move(box.x + from[0], box.y + from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + to[0], box.y + to[1], { steps: 8 });
  await page.mouse.up();
}

async function picture(page: Page, width = 640, height = 480, noise = false) {
  const url = await page.evaluate(
    ([w, h, noisy]) => {
      const c = document.createElement("canvas");
      c.width = w as number;
      c.height = h as number;
      const x = c.getContext("2d")!;
      const colours = ["#c0392b", "#2980b9", "#f1c40f", "#27ae60"];
      const size = noisy ? 4 : 80;
      for (let i = 0; i < (c.width * c.height) / (size * size); i++) {
        x.fillStyle = noisy ? `hsl(${Math.random() * 360} 80% 50%)` : colours[i % 4]!;
        x.fillRect((i * size) % c.width, Math.floor((i * size) / c.width) * size, size, size);
      }
      return c.toDataURL("image/png");
    },
    [width, height, noise] as const,
  );
  return { name: "picture.png", mimeType: "image/png", buffer: Buffer.from(url.split(",")[1]!, "base64") };
}

async function save(page: Page, format: "PNG" | "SVG" | "MP4") {
  const menu = page.getByRole("button", { name: "Save", exact: true });
  if ((await menu.getAttribute("aria-expanded")) === "false") await menu.click();
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 60_000 }),
    page.getByRole("button", { name: format, exact: true }).click(),
  ]);
  return { name: download.suggestedFilename(), bytes: readFileSync(await download.path()) };
}

test.describe("board features", () => {
  test.afterEach(async ({ browser }) => {
    await Promise.all(browser.contexts().map((c) => c.close()));
  });

  test("a picture added by one person appears for the others, and survives a reload", async ({ browser }) => {
    const id = room();
    const a = await openBoard(browser, id);
    const b = await openBoard(browser, id);
    await a.getByLabel("Picture file").setInputFiles(await picture(a));
    await expect.poll(() => nodes(b).then((n) => n.map((x) => x.type))).toEqual(["image"]);
    const [image] = await nodes(b);
    expect(image!.width / image!.height).toBeCloseTo(640 / 480, 1);
    expect(image!.src).toMatch(/^data:image\/(webp|png|jpeg);base64,/);

    await b.reload();
    await expect(b.getByTestId("connection-status")).toContainText("Live", { timeout: 15_000 });
    await expect.poll(() => nodes(b).then((n) => n.length)).toBe(1);
  });

  test("several large, detailed pictures still sync to someone who joins later", async ({ browser }) => {
    const id = room();
    const a = await openBoard(browser, id);
    for (let i = 1; i <= 6; i++) {
      await a.getByLabel("Picture file").setInputFiles(await picture(a, 1600, 1200, true));
      await expect.poll(() => nodes(a).then((n) => n.length), { timeout: 20_000 }).toBe(i);
    }
    const late = await openBoard(browser, id);
    await expect.poll(() => nodes(late).then((n) => n.length), { timeout: 20_000 }).toBe(6);
    expect(await nodes(late)).toEqual(await nodes(a));
  });

  test("a file that isn't a picture is refused with a reason", async ({ browser }) => {
    const a = await openBoard(browser, room());
    await a.getByLabel("Picture file").setInputFiles({ name: "x.gif", mimeType: "image/gif", buffer: Buffer.from("GIF89a") });
    await expect(a.getByTestId("board-notice")).toHaveText("Use a PNG, JPG or WebP picture.");
    expect(await nodes(a)).toEqual([]);
  });

  test("an area can be styled, compared and shared (T4.3)", async ({ browser }) => {
    const id = room();
    const a = await openBoard(browser, id);
    const b = await openBoard(browser, id);
    await a.keyboard.press("r");
    await drag(a, [500, 250], [650, 380]);
    await a.keyboard.press("o");
    await drag(a, [620, 330], [780, 450]);

    await a.keyboard.press("s");
    await drag(a, [460, 210], [820, 480]);
    await expect(a.getByRole("heading", { name: "Style this area" })).toBeVisible();
    await a.getByRole("button", { name: "Great Wave" }).click();
    await expect(a.getByTestId("style-status")).toHaveText(/^\d+ ms on (WASM|WEBGPU|WEBGL)/, { timeout: 90_000 });

    // the preview really differs from the original
    const difference = await a.evaluate(() => {
      const [before, after] = [...document.querySelectorAll<HTMLCanvasElement>("[data-testid=style-region] canvas")];
      const px = (c: HTMLCanvasElement) => c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      const p = px(before!);
      const q = px(after!);
      let sum = 0;
      for (let i = 0; i < p.length; i++) sum += Math.abs(p[i]! - q[i]!);
      return sum / p.length;
    });
    expect(difference).toBeGreaterThan(10);

    const slider = a.getByLabel("Compare before and after");
    await slider.fill("20");
    await expect(slider).toHaveAttribute("aria-valuetext", "20% before, 80% after");
    expect((await nodes(b)).length).toBe(2); // nobody else sees the preview

    const axe = await new AxeBuilder({ page: a }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
    expect(axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious")).toEqual([]);
    await a.screenshot({ path: "test-results/style-region.png" });

    await a.getByRole("button", { name: "Add to board" }).click();
    await expect.poll(() => nodes(b).then((n) => n.map((x) => x.type))).toEqual(["rect", "ellipse", "image"]);
    const styled = (await nodes(b))[2]!;
    expect(styled).toMatchObject({ styleId: "wave", width: 360, height: 270 });
    expect(styled.sourceNodeIds).toHaveLength(2);
    await expect(a.getByTestId("style-region")).toHaveCount(0);
  });

  test("an empty area says there is nothing to style", async ({ browser }) => {
    const a = await openBoard(browser, room());
    await a.keyboard.press("s");
    await drag(a, [460, 210], [820, 480]);
    await a.getByRole("button", { name: "Mosaic" }).click();
    await expect(a.getByTestId("style-status")).toContainText("nothing in this area");
  });

  test("the board saves as PNG, SVG and video", async ({ browser }) => {
    const a = await openBoard(browser, room());
    await a.getByRole("button", { name: "Save", exact: true }).click();
    await expect(a.getByRole("button", { name: "PNG", exact: true })).toBeDisabled(); // nothing to save yet
    await a.keyboard.press("Escape");
    await a.keyboard.press("p");
    await drag(a, [300, 300], [420, 360]);
    await a.keyboard.press("a");
    await drag(a, [300, 450], [480, 420]);
    await a.keyboard.press("n");
    await a.mouse.click(760, 300);
    await a.getByLabel("Sticky note text").fill('Tom & "Ann" <3 a long note that has to wrap over lines');
    await a.keyboard.press("Escape");
    await a.getByLabel("Picture file").setInputFiles(await picture(a, 160, 120));
    await expect.poll(() => nodes(a).then((n) => n.length)).toBe(4);

    const png = await save(a, "PNG");
    expect(png.name).toMatch(/\.png$/);
    expect(png.bytes.subarray(1, 4).toString()).toBe("PNG");

    const svg = await save(a, "SVG");
    const text = svg.bytes.toString();
    expect(text).toContain("Tom &amp; &quot;Ann&quot; &lt;3");
    expect(text).toContain('href="data:image/');
    expect(await a.evaluate((s) => new DOMParser().parseFromString(s, "image/svg+xml").querySelector("parsererror"), text)).toBeNull();

    const video = await save(a, "MP4");
    const isMp4 = video.bytes.subarray(4, 8).toString() === "ftyp";
    const isWebm = video.bytes.readUInt32BE(0) === 0x1a45dfa3;
    expect(video.name.endsWith(".mp4") ? isMp4 : isWebm).toBe(true);
    expect(video.bytes.length).toBeGreaterThan(5000);
    if (process.env.KEEP_EXPORTS) {
      const { writeFileSync } = await import("node:fs");
      for (const f of [png, svg, video]) writeFileSync(`${process.env.KEEP_EXPORTS}/${f.name.split(".").pop()}.${f.name.split(".").pop()}`, f.bytes);
      await a.keyboard.press("Escape");
      await a.screenshot({ path: `${process.env.KEEP_EXPORTS}/screen.png` });
    }
  });
});
