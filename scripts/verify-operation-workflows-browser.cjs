/* Real Next/React application; only API receipts/auth/generation are browser-local
 * fixtures. Covers Creation Home (cases removed + 7 non-apparel operation workflow
 * cards) and full Canvas preset workflow journey (launch -> missing-input guard ->
 * upload product #1 -> edit prompt -> single step run -> in-place replace with
 * product #2 -> one-click run all). No paid supplier calls. */
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { buildSync } = require("esbuild");

const out = path.resolve(process.env.WORKFLOW_EVIDENCE || "output/operation-workflows-browser");
fs.mkdirSync(out, { recursive: true });

const policyPath = path.join(out, "feature-policy.cjs");
buildSync({
  entryPoints: ["src/lib/feature-access/catalog.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: policyPath,
});
const { DEFAULT_POLICY } = require(policyPath);

const presetsPath = path.join(out, "operation-workflows.cjs");
buildSync({
  entryPoints: ["src/lib/canvas/operation-workflows.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: presetsPath,
});
const { OPERATION_WORKFLOW_PRESETS, operationWorkflowById } = require(presetsPath);

const origin = process.env.WORKFLOW_ORIGIN || "http://127.0.0.1:3198";
const user = {
  email: "ops-workflow@example.test",
  name: "运营验收",
  plan: "pro",
  creditsTotal: 2000,
  creditsUsed: 0,
  joinedAt: "2026-12-01T00:00:00Z",
  renewsAt: "2027-01-01T00:00:00Z",
  invoices: [],
};

// Real 1x1 PNG & real product webp images for upload and generated results
const placeholderPng = fs.readFileSync("public/demos/workbench-v2/suite-coffee-src.webp");
const productPhoto1 = fs.readFileSync("public/demos/workbench-v2/suite-coffee-main.webp");
const productPhoto2 = fs.readFileSync("public/demos/workbench-v2/suite-speaker-main.webp");
const generatedPhoto = fs.readFileSync("public/demos/workbench-v2/suite-coffee-scene.webp");

// Convert a tiny valid PNG buffer for file chooser upload (input accepts png/jpeg/webp)
const uploadFile1 = path.join(out, "product-v1.webp");
const uploadFile2 = path.join(out, "product-v2.webp");
fs.writeFileSync(uploadFile1, productPhoto1);
fs.writeFileSync(uploadFile2, productPhoto2);

const results = {
  tier: "Real Next application + browser API fixtures; no paid provider",
  checks: [],
  failures: [],
  errors: [],
  screenshots: [],
  telemetry: {
    presetCreates: 0,
    workflowFills: 0,
    localEdits: 0,
    textSaves: 0,
    downloadedRefs: [],
    imagegenSubmissions: [],
  },
};

function check(name, condition) {
  assert.ok(condition, name);
  results.checks.push(name);
  console.log("PASS " + name);
}

// Stateful in-memory backend fixture mirroring real Naumi API contracts
const state = {
  artworks: [],
  textNodes: [],
  manifests: [],
  projectNames: {},
  nodeSettings: {},
  mediaByUrl: new Map(),
  jobsById: new Map(),
  plansByQuoteId: new Map(),
  fillSeq: 0,
  inputSeq: 0,
  genSeq: 0,
};

function buildPresetResult(presetId, operationId) {
  const preset = operationWorkflowById(presetId);
  assert.ok(preset, `unknown preset ${presetId}`);
  const idByKey = new Map();
  for (const slot of preset.inputs) {
    idByKey.set(slot.key, `${slot.kind === "text" ? "text" : "art"}-preset-${preset.id}-${slot.key}`);
  }
  for (const step of preset.steps) {
    idByKey.set(step.key, `text-preset-${preset.id}-${step.key}`);
  }
  const firstImg = preset.inputs.find((s) => s.kind === "image");
  const root = idByKey.get(firstImg.key);
  const projectKey = `tree:${root}`;
  const groupId = `preset-group-${preset.id}`;
  const now = new Date().toISOString();

  const artworks = [];
  const textNodes = [];
  const settings = {};
  const origins = [];
  const members = [];

  let order = 0;
  for (const slot of preset.inputs) {
    const id = idByKey.get(slot.key);
    members.push(id);
    if (slot.kind === "image") {
      const imgUrl = `/media/fixture-placeholder-${slot.key}.webp`;
      state.mediaByUrl.set(imgUrl, placeholderPng);
      artworks.push({
        id,
        title: slot.title,
        category: "main",
        prompt: "",
        status: "completed",
        image: imgUrl,
        gradient: "from-slate-100 to-slate-50",
        parentId: null,
        parentIds: [],
        groupId: root,
        canvasGroupId: null,
        source: "workflow-placeholder",
        origin: "canvas",
        canvasX: slot.x,
        canvasY: slot.y,
        width: 512,
        height: 512,
        canvasWidth: slot.width,
        canvasHeight: slot.height,
        createdAt: now,
      });
      settings[id] = { order: order++, locked: false, text: { fontSize: 14, fontWeight: "400", color: null, align: "left", lineHeight: 1.65 } };
      origins.push({
        id,
        sourceId: slot.key,
        modelLabel: "",
        parameters: { presetId: preset.id, role: "input", uploadLabel: slot.uploadLabel || "上传商品图" },
        groups: [groupId],
        rotation: 0,
        flipX: false,
        opacity: 1,
        missingAsset: "请上传初始商品图",
        sourceWidth: slot.width,
        sourceHeight: slot.height,
      });
    } else {
      textNodes.push({
        id,
        projectKey,
        title: slot.title,
        prompt: "",
        content: slot.defaultContent || "",
        status: "completed",
        canvasX: slot.x,
        canvasY: slot.y,
        width: slot.width,
        height: slot.height,
        createdAt: now,
        updatedAt: now,
        sourceIds: [],
        targetIds: [],
        productIds: [],
      });
      settings[id] = { order: order++, locked: false, text: { fontSize: 14, fontWeight: "400", color: null, align: "left", lineHeight: 1.65 } };
      origins.push({
        id,
        sourceId: slot.key,
        modelLabel: "",
        parameters: { presetId: preset.id, role: "brief" },
        groups: [groupId],
        rotation: 0,
        flipX: false,
        opacity: 1,
      });
    }
  }

  for (let i = 0; i < preset.steps.length; i++) {
    const step = preset.steps[i];
    const id = idByKey.get(step.key);
    members.push(id);
    textNodes.push({
      id,
      projectKey,
      title: step.title,
      prompt: "",
      content: step.prompt,
      status: "completed",
      canvasX: step.x,
      canvasY: step.y,
      width: step.width,
      height: step.height,
      createdAt: now,
      updatedAt: now,
      sourceIds: step.sourceKeys.map((k) => idByKey.get(k)),
      targetIds: [],
      productIds: [],
    });
    settings[id] = { order: order++, locked: false, text: { fontSize: 14, fontWeight: "400", color: null, align: "left", lineHeight: 1.65 } };
    origins.push({
      id,
      sourceId: step.key,
      modelLabel: "",
      parameters: { presetId: preset.id, role: "step", ratio: step.ratio, stepIndex: i },
      groups: [groupId],
      rotation: 0,
      flipX: false,
      opacity: 1,
    });
  }

  const manifest = {
    operationId,
    projectKey,
    source: "naumi-preset",
    presetId: preset.id,
    version: "1.0.0",
    groups: [{ id: groupId, title: preset.title, members }],
    decorations: [],
    origins,
  };

  state.artworks.push(...artworks);
  state.textNodes.push(...textNodes);
  state.manifests.push(manifest);
  state.projectNames[projectKey] = preset.title;
  Object.assign(state.nodeSettings, settings);

  return {
    operationId,
    presetId: preset.id,
    projectKey,
    projectName: preset.title,
    artworks,
    textNodes,
    settings,
    missingReferences: 0,
    manifest,
  };
}

function parseMultipartField(bodyStr, fieldName) {
  const re = new RegExp(`name="${fieldName}"\\r?\\n\\r?\\n([\\s\\S]*?)\\r?\\n--`);
  const match = re.exec(bodyStr);
  return match ? match[1] : "";
}

async function shot(page, name, fullPage = false) {
  await page.waitForFunction(
    () =>
      [...document.images]
        .filter((im) => im.loading !== "lazy" && im.getBoundingClientRect().width > 0)
        .every((im) => im.complete && im.naturalWidth > 0),
    {},
    { timeout: 15000 }
  );
  await page.waitForTimeout(350);
  const file = path.join(out, `${name}.png`);
  await page.screenshot({ path: file, fullPage });
  results.screenshots.push(file);
}

let activeBrowser = null;
async function run() {
  const browser = await chromium.launch({ headless: true });
  activeBrowser = browser;
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  page.on("pageerror", (e) => results.errors.push("pageerror: " + String(e)));

  await context.route(/\/media\/fixture-.*\.webp/, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const buf = state.mediaByUrl.get(pathname) || generatedPhoto;
    return route.fulfill({ contentType: "image/webp", body: buf });
  });

  await context.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const method = req.method();
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }).catch(() => {});

    if (p === "/api/config") {
      const resp = await route.fetch();
      return json({ ...(await resp.json()), db: true, multiUser: true });
    }
    if (p === "/api/auth/session") return json({ user });
    if (p === "/api/feature-access") return json({ email: user.email, policy: DEFAULT_POLICY });
    if (p === "/api/enterprise") return json({ enterprises: [] });
    if (p === "/api/account") return json({ persisted: true, user, artworks: state.artworks, stats: { today: 0, total: state.artworks.length } });
    if (p === "/api/models") {
      return json({
        managed: true,
        supported: true,
        feature: url.searchParams.get("feature"),
        version: 1,
        defaultModelId: "img-alpha",
        models: [
          {
            id: "img-alpha",
            label: "Alpha 图像",
            modality: "image",
            supportsEdit: true,
            qualities: ["medium", "high"],
            generationParameters: { ratios: ["1:1", "3:4", "4:3", "16:9", "9:16"], resolutions: ["1K", "2K"] },
          },
        ],
      });
    }
    if (p === "/api/video/catalog") {
      return json({ ok: true, version: 1, configured: true, defaultModel: "vid-alpha", models: [] });
    }
    if (p === "/api/billing/quote") {
      return json({ ok: true, credits: 4, totalCredits: 4, estimatedCredits: 4, price: 4 });
    }
    if (p === "/api/agent/session") return json({ sessions: [] });
    if (p === "/api/canvas/projects") return json({ persisted: true, projects: [] });
    if (p === "/api/projects") return json({ names: state.projectNames });
    if (p === "/api/artworks" || p === "/api/artworks/get") {
      const ids = url.searchParams.get("ids")?.split(",").filter(Boolean);
      const rows = ids ? state.artworks.filter((a) => ids.includes(a.id)) : state.artworks;
      return json({ artworks: rows, persisted: true });
    }
    if (p === "/api/canvas/text-nodes") {
      if (method === "GET") return json({ nodes: state.textNodes, persisted: true });
      if (method === "POST" || method === "PATCH") {
        const body = req.postDataJSON();
        results.telemetry.textSaves++;
        const node = state.textNodes.find((n) => n.id === body.id);
        if (node) {
          if (typeof body.content === "string") node.content = body.content;
          if (typeof body.title === "string") node.title = body.title;
          if (typeof body.width === "number") node.width = body.width;
          if (typeof body.height === "number") node.height = body.height;
          if (Array.isArray(body.targetIds)) node.targetIds = body.targetIds;
          if (Array.isArray(body.sourceIds)) node.sourceIds = body.sourceIds;
          node.updatedAt = new Date().toISOString();
          return json({ persisted: true, node });
        }
        return json({ persisted: true, node: body });
      }
      return json({ persisted: true });
    }
    if (p === "/api/canvas/node-settings") return json({ settings: state.nodeSettings, persisted: true });
    if (p === "/api/canvas/workflow-import") {
      if (method === "GET") return json({ manifests: state.manifests });
      return json({ ok: true });
    }
    if (p === "/api/canvas/operation-workflows" && method === "POST") {
      const body = req.postDataJSON();
      results.telemetry.presetCreates++;
      const created = buildPresetResult(body.presetId, body.operationId);
      return json({ ok: true, result: created });
    }
    if (p === "/api/canvas/workflow-import/asset" && method === "POST") {
      const raw = req.postDataBuffer()?.toString("latin1") || "";
      const id = parseMultipartField(raw, "id");
      const operationId = parseMultipartField(raw, "operationId");
      results.telemetry.workflowFills++;
      const node = state.artworks.find((a) => a.id === id);
      assert.ok(node, `fill target not found: ${id}`);
      const beforeAsset = { image: node.image, source: node.source, width: node.width, height: node.height };
      const fillNum = ++state.fillSeq;
      const newUrl = `/media/fixture-filled-${fillNum}.webp`;
      state.mediaByUrl.set(newUrl, fillNum === 1 ? productPhoto1 : productPhoto2);
      const afterAsset = { image: newUrl, source: "workflow-input", width: 800, height: 800 };
      Object.assign(node, afterAsset);
      return json({ ok: true, node, assetOperationId: operationId, beforeAsset, afterAsset });
    }
    if (p === "/api/canvas/local-image-edit") {
      results.telemetry.localEdits++;
      return json({ error: "unexpected local-image-edit on workflow input" }, 500);
    }
    if (p === "/api/canvas/history") return json({ ok: true });
    if (p === "/api/canvas/image-tasks" || p === "/api/video/tasks" || p === "/api/video/workflows") {
      return json({ tasks: [], workflows: [], persisted: true });
    }
    if (
      p.startsWith("/api/canvas/video-nodes") ||
      p.startsWith("/api/canvas/director-nodes") ||
      p.startsWith("/api/canvas/character-nodes") ||
      p.startsWith("/api/canvas/scene-nodes") ||
      p.startsWith("/api/canvas/audio-nodes") ||
      p.startsWith("/api/canvas/timeline-nodes") ||
      p.startsWith("/api/canvas/comfy-nodes") ||
      p.startsWith("/api/canvas/image-prompts")
    ) {
      return json({ nodes: [], prompts: [], persisted: true });
    }
    if (p === "/api/download") {
      const targetUrl = url.searchParams.get("u") || "";
      results.telemetry.downloadedRefs.push(targetUrl);
      return route.fulfill({ contentType: "image/webp", body: state.mediaByUrl.get(targetUrl) || productPhoto1 });
    }
    if (p === "/api/artworks/position" && method === "POST") {
      const body = req.postDataJSON();
      const art = state.artworks.find((a) => a.id === body.id);
      if (art) {
        if (typeof body.x === "number") art.canvasX = body.x;
        if (typeof body.y === "number") art.canvasY = body.y;
      }
      return json({ ok: true });
    }
    if (p === "/api/imagegen/inputs" && method === "POST") {
      const seq = ++state.inputSeq;
      const url = `/media/fixture-uploaded-input-${seq}.webp`;
      state.mediaByUrl.set(url, state.fillSeq >= 2 ? productPhoto2 : productPhoto1);
      return json({ artworkId: `input-asset-${seq}`, url, width: 800, height: 800 });
    }
    if (p === "/api/imagegen/plan" && method === "POST") {
      const reqBody = req.postDataJSON();
      const quoteId = `quote-${reqBody.operationId}`;
      state.plansByQuoteId.set(quoteId, reqBody);
      return json({
        billingVersion: 1,
        modelVersion: 1,
        totalCredits: 4,
        confirmationRequired: false,
        warnings: [],
        quote: { id: quoteId },
      });
    }
    if (p === "/api/imagegen" && method === "POST") {
      const body = req.postDataJSON();
      const planned = state.plansByQuoteId.get(body.quoteId) || body;
      const operationId = body.operationId || planned.operationId;
      const prompt = planned.prompt || "";
      const ratio = planned.parameters?.ratio || "1:1";
      const count = String(planned.variants ?? 1);
      const parentId = planned.sourceNodeId || "";
      results.telemetry.imagegenSubmissions.push({
        prompt,
        ratio,
        count,
        parentId,
        inputArtworkIds: (planned.inputs || []).map((i) => i.artworkId),
      });
      const seq = ++state.genSeq;
      const jobId = `imagegen-${operationId}`;
      const artId = `art-gen-${seq}`;
      const imgUrl = `/media/fixture-generated-${seq}.webp`;
      state.mediaByUrl.set(imgUrl, generatedPhoto);
      const generatedArt = {
        id: artId,
        title: `生成成品 ${seq}`,
        category: "main",
        prompt,
        ratio,
        status: "completed",
        image: imgUrl,
        gradient: "from-slate-100 to-slate-50",
        parentId: parentId || null,
        parentIds: [],
        groupId: state.artworks[0]?.groupId || artId,
        origin: "canvas",
        canvasX: 950,
        canvasY: (seq - 1) * 260,
        width: 1024,
        height: ratio === "3:4" ? 1365 : 1024,
        canvasWidth: 320,
        canvasHeight: ratio === "3:4" ? 426 : 320,
        createdAt: new Date().toISOString(),
      };
      state.artworks.push(generatedArt);
      state.jobsById.set(jobId, {
        status: "done",
        images: [{ id: artId, url: imgUrl, width: generatedArt.width, height: generatedArt.height }],
      });
      return json({ ok: true, jobId, operationId });
    }
    if (p === "/api/generate-image" && method === "GET") {
      const jobId = url.searchParams.get("job") || "";
      const job = state.jobsById.get(jobId);
      return json(job || { status: "error", error: "unknown job" }, job ? 200 : 404);
    }
    if (p === "/api/media/image-cache" || p === "/api/public-image-cache") {
      const sources = req.postDataJSON().sources || [];
      return json({
        account: user.email,
        results: Object.fromEntries(
          sources.map((src) => [src, { account: user.email, source: src, version: "v1", fetchUrl: src, bytes: 1024, contentType: "image/webp" }])
        ),
      });
    }
    if (p === "/api/media/variant") {
      const src = url.searchParams.get("src") || "";
      return route.fulfill({ contentType: "image/webp", body: state.mediaByUrl.get(src) || generatedPhoto });
    }
    if (p === "/api/templates" || p === "/api/templates/categories") {
      return json({ templates: [], categories: [], total: 0 });
    }
    return route.continue();
  });

  // 1. Creation Home visual & functional verification
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.getByTestId("operation-workflows-section").waitFor();

  check("home-no-templates-section", (await page.locator("#templates, [data-creation-templates]").count()) === 0);
  const homeBodyText = await page.locator("body").innerText();
  check("home-no-apparel-anywhere", !homeBodyText.includes("服装上身") && !homeBodyText.includes("服装去皱"));
  for (const preset of OPERATION_WORKFLOW_PRESETS) {
    const card = page.getByTestId(`workflow-card-${preset.id}`);
    await card.waitFor();
    const href = await card.getAttribute("href");
    check(`home-card-href-${preset.id}`, href === `/canvas?workflow=${encodeURIComponent(preset.id)}`);
  }
  check("home-left-nav-templates-retained", (await page.locator('aside a[href="/templates"]').count()) === 1);
  check("home-desktop-no-overflow", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

  await page.waitForFunction(() => {
    const imgs = Array.from(document.querySelectorAll('[data-testid="operation-workflows-section"] img'));
    return imgs.length >= 24 && imgs.every((img) => img.complete && img.naturalWidth > 0);
  }, {}, { timeout: 15000 });
  check("home-all-showcase-before-after-images-loaded", true);

  // Verify uniform equal-size 4x2 grid geometry on 1600px desktop
  const cardRects = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-testid^="workflow-card-"]')).map((el) => {
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    })
  );
  check(
    "home-all-eight-cards-equal-size",
    cardRects.length === 8 &&
      cardRects.every((r) => Math.abs(r.w - cardRects[0].w) <= 2 && Math.abs(r.h - cardRects[0].h) <= 2)
  );

  // Verify resting state before hovering
  const restMetrics = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="workflow-card-product-template-swap"]');
    const beforeLayer = card.querySelector("[data-workflow-before-layer]");
    const pip = card.querySelector("[data-workflow-before-pip]");
    const intro = card.querySelector("[data-workflow-intro]");
    return {
      cardH: Math.round(card.getBoundingClientRect().height),
      beforeOpacity: Number(getComputedStyle(beforeLayer).opacity),
      pipOpacity: Number(getComputedStyle(pip).opacity),
      introHeight: Math.round(intro.getBoundingClientRect().height),
    };
  });
  check(
    "home-card-resting-clean-state",
    restMetrics.beforeOpacity === 0 && restMetrics.pipOpacity > 0.9 && restMetrics.introHeight <= 1
  );

  await shot(page, "01-home-light-1600", true);

  // Verify dynamic Before/After wipe animation + beginner intro reveal on hover
  const swapCard = page.getByTestId("workflow-card-product-template-swap");
  await swapCard.hover();
  await page.waitForTimeout(380);
  const hoverSample1 = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="workflow-card-product-template-swap"]');
    const beforeLayer = card.querySelector("[data-workflow-before-layer]");
    const splitLine = card.querySelector("[data-workflow-split-line]");
    const pip = card.querySelector("[data-workflow-before-pip]");
    const tags = card.querySelector("[data-workflow-compare-tags]");
    const intro = card.querySelector("[data-workflow-intro]");
    return {
      cardH: Math.round(card.getBoundingClientRect().height),
      beforeOpacity: Number(getComputedStyle(beforeLayer).opacity),
      splitLeft: parseFloat(getComputedStyle(splitLine).left),
      pipOpacity: Number(getComputedStyle(pip).opacity),
      tagsOpacity: Number(getComputedStyle(tags).opacity),
      introHeight: Math.round(intro.getBoundingClientRect().height),
      introOpacity: Number(getComputedStyle(intro).opacity),
    };
  });
  await page.waitForTimeout(650);
  const hoverSample2 = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="workflow-card-product-template-swap"]');
    const splitLine = card.querySelector("[data-workflow-split-line]");
    return { splitLeft: parseFloat(getComputedStyle(splitLine).left) };
  });
  check(
    "home-hover-reveals-before-after-and-intro",
    hoverSample1.beforeOpacity > 0.9 &&
      hoverSample1.tagsOpacity > 0.9 &&
      hoverSample1.pipOpacity < 0.1 &&
      hoverSample1.introHeight >= 18 &&
      hoverSample1.introOpacity > 0.9 &&
      Math.abs(hoverSample1.cardH - restMetrics.cardH) <= 2
  );
  check("home-hover-wipe-actively-animates", Math.abs(hoverSample2.splitLeft - hoverSample1.splitLeft) >= 12);
  await shot(page, "01b-home-hover-swap-1600", false);

  // Also capture hover states on packaging-design-suite and bestseller-replicate for visual review
  await page.getByTestId("workflow-card-packaging-design-suite").hover();
  await page.waitForTimeout(850);
  await shot(page, "01c-home-hover-packaging-1600", false);

  await page.getByTestId("workflow-card-bestseller-replicate").hover();
  await page.waitForTimeout(850);
  await shot(page, "01d-home-hover-bestseller-1600", false);

  // Move pointer away to restore resting state before dark screenshot
  await page.mouse.move(10, 10);
  await page.waitForTimeout(320);

  await page.getByRole("button", { name: "切换为深色主题" }).click();
  await shot(page, "02-home-dark-1600", true);
  await page.getByRole("button", { name: "切换为浅色主题" }).click();

  // Check responsive viewports on Creation Home
  for (const [w, h, label] of [
    [1280, 800, "03-home-light-1280"],
    [1024, 900, "04-home-light-1024"],
    [390, 844, "05-home-mobile-390"],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(200);
    check(`home-no-overflow-${w}`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await shot(page, label, true);
  }

  // Restore desktop viewport and click primary operation workflow card
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.getByTestId("workflow-card-new-product-main-suite").click();
  await page.waitForURL("**/canvas?project=tree%3Aart-preset-new-product-main-suite-product", { timeout: 45000 });

  await page.getByTestId("workflow-group").waitFor();
  await page.getByTestId("workflow-upload-input").waitFor();
  check("canvas-preset-created-once", results.telemetry.presetCreates === 1);
  check("canvas-status-waiting-input", (await page.getByTestId("workflow-preset-status").innerText()).includes("0/1"));
  check("canvas-four-step-upload-guards", (await page.getByTestId("workflow-step-upload-first").count()) === 4);
  check("canvas-zero-gen-before-upload", results.telemetry.imagegenSubmissions.length === 0);
  check("canvas-zero-spurious-text-saves-on-open", results.telemetry.textSaves === 0);

  await shot(page, "06-canvas-workflow-initial");

  // Upload Product #1 into initial slot
  const [chooser1] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByTestId("workflow-upload-input").click(),
  ]);
  await chooser1.setFiles(uploadFile1);

  await page.getByTestId("workflow-preset-run-all").waitFor();
  check("canvas-fill-1-succeeded", results.telemetry.workflowFills === 1 && results.telemetry.localEdits === 0);
  check("canvas-status-ready", (await page.getByTestId("workflow-preset-status").innerText()).includes("初始图已就绪"));
  check("canvas-replace-button-visible", await page.getByTestId("workflow-replace-input").isVisible());
  check("canvas-four-step-run-buttons", (await page.getByTestId("workflow-step-run").count()) === 4);

  await shot(page, "07-canvas-workflow-uploaded");

  // Edit step 1 prompt and run ONLY step 1
  const firstPromptArea = page.locator('textarea[aria-label="文字内容"]').first();
  await firstPromptArea.fill("自定义电商白底主图提示词：保留咖啡机金属拉丝质感与全部标识。");
  await firstPromptArea.blur();
  await page.waitForTimeout(300);

  await page.getByTestId("workflow-step-run").first().click();
  await page.waitForFunction(() => document.querySelectorAll('img[alt="生成成品 1"]').length > 0, {}, { timeout: 15000 });
  check(
    "single-step-run-uses-edited-prompt-and-ratio",
    results.telemetry.imagegenSubmissions.length === 1 &&
      results.telemetry.imagegenSubmissions[0].prompt.includes("自定义电商白底主图提示词") &&
      results.telemetry.imagegenSubmissions[0].ratio === "1:1" &&
      results.telemetry.imagegenSubmissions[0].count === "1"
  );

  // Replace initial product image IN-PLACE with Product #2
  const [chooser2] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByTestId("workflow-replace-input").click(),
  ]);
  await chooser2.setFiles(uploadFile2);
  await page.waitForFunction(() => true);
  await page.waitForTimeout(600);

  check("replace-initial-image-stays-in-place", results.telemetry.workflowFills === 2 && results.telemetry.localEdits === 0);
  const inputArt = state.artworks.find((a) => a.id === "art-preset-new-product-main-suite-product");
  check("input-node-updated-in-place", inputArt && inputArt.source === "workflow-input" && inputArt.image.includes("fixture-filled-2"));

  // Click One-Click Run All (4 steps)
  await page.getByTestId("workflow-preset-run-all").click();
  await page.waitForFunction(() => document.querySelectorAll('img[alt^="生成成品 "]').length >= 5, {}, { timeout: 20000 });

  const batchSubs = results.telemetry.imagegenSubmissions.slice(1);
  check("run-all-submitted-4-steps", batchSubs.length === 4);
  check(
    "run-all-preserves-each-step-ratio-and-count-1",
    batchSubs.every((s) => s.count === "1") &&
      batchSubs.filter((s) => s.ratio === "1:1").length === 3 &&
      batchSubs.filter((s) => s.ratio === "3:4").length === 1
  );
  check(
    "run-all-references-same-input-node-id",
    batchSubs.every((s) => s.parentId === "art-preset-new-product-main-suite-product")
  );
  const firstRunRef = results.telemetry.downloadedRefs[0];
  const batchRunRefs = results.telemetry.downloadedRefs.slice(1);
  check(
    "single-run-used-product-1-and-run-all-used-product-2",
    firstRunRef === "/media/fixture-filled-1.webp" &&
      batchRunRefs.length === 4 &&
      batchRunRefs.every((u) => u === "/media/fixture-filled-2.webp") &&
      batchSubs.every((s) => Array.isArray(s.inputArtworkIds) && s.inputArtworkIds.length === 1 && s.inputArtworkIds[0] !== results.telemetry.imagegenSubmissions[0].inputArtworkIds[0])
  );
  await shot(page, "08-canvas-workflow-after-run-all");

  // 2-input preset workflow check: bestseller-replicate (0/2 -> 1/2 -> 2/2 ready)
  await page.goto(`${origin}/canvas?workflow=bestseller-replicate`, { waitUntil: "domcontentloaded" });
  await page.waitForURL("**/canvas?project=tree%3Aart-preset-bestseller-replicate-product", { timeout: 45000 });
  await page.getByTestId("workflow-preset-status").waitFor();
  check("multi-input-starts-0-of-2", (await page.getByTestId("workflow-preset-status").innerText()).includes("0/2"));
  const [mChooser1] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByTestId("workflow-preset-upload").click(),
  ]);
  await mChooser1.setFiles(uploadFile1);
  await page.waitForFunction(
    () => document.querySelector('[data-testid="workflow-preset-status"]')?.textContent?.includes("1/2"),
    {},
    { timeout: 15000 }
  );
  check("multi-input-advances-1-of-2-still-blocked", (await page.getByTestId("workflow-preset-run-all").count()) === 0);
  const [mChooser2] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByTestId("workflow-preset-upload").click(),
  ]);
  await mChooser2.setFiles(uploadFile2);
  await page.getByTestId("workflow-preset-run-all").waitFor();
  check("multi-input-ready-2-of-2", (await page.getByTestId("workflow-preset-run-all").innerText()).includes("3 张"));
  check("no-runtime-page-errors", results.errors.length === 0);

  await shot(page, "09-canvas-bestseller-2-inputs");

  await browser.close();
}

run()
  .catch((err) => {
    results.failures.push(String(err.stack || err));
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try { await activeBrowser?.close(); } catch {}
    fs.writeFileSync(path.join(out, "RESULTS.json"), JSON.stringify(results, null, 2));
    console.log(
      "OPERATION_WORKFLOWS_BROWSER=" +
        JSON.stringify({
          checks: results.checks.length,
          failed: results.failures.length,
          errors: results.errors.length,
          screenshots: results.screenshots.length,
          supplierCalls: 0,
        })
    );
  });
