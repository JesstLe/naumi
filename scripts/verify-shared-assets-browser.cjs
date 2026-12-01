// Real Next UI + native account sessions + isolated PG, no application route mocks.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const out = path.resolve(
  process.env.SHARED_ASSET_BROWSER_EVIDENCE || "output/shared-assets-browser",
);
let fixture, browser;
const events = [],
  failures = [],
  pages = [];
let checks = 0;
const pass = (name) => {
  checks++;
  console.log("PASS " + checks + " " + name);
};
async function boot() {
  await fs.mkdir(out, { recursive: true });
  if (!process.env.SHARED_ASSET_BROWSER_EXTERNAL) {
    fixture = spawn(
      process.execPath,
      ["--conditions=react-server", "scripts/serve-shared-assets-fixture.cjs"],
      {
        cwd: process.cwd(),
        env: { ...process.env, EVIDENCE_OUT: out },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Fixture startup timeout")),
        60000,
      );
      fixture.on("exit", (code) => {
        clearTimeout(timer);
        reject(Error("Fixture exited " + code));
      });
      fixture.stdout.on("data", (d) => {
        events.push(String(d));
        if (String(d).includes("SHARED_ASSET_FIXTURE=")) {
          clearTimeout(timer);
          resolve();
        }
      });
      fixture.stderr.on("data", (d) => events.push(String(d)));
    });
  }
  let ready = false;
  for (let i = 0; i < 90; i++) {
    try {
      const r = await fetch("http://127.0.0.1:14991/api/version");
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (!ready) throw Error("Actual Next readiness timeout");
  // Compile actual dev routes before measuring UI behavior; cold on-demand Next
  // compilation is not a substitute server and must not consume a client deadline.
  const state = await (await fetch("http://127.0.0.1:14990/state")).json();
  const session = await fetch("http://127.0.0.1:14990/session?actor=member", {
      redirect: "manual",
    }),
    cookie = session.headers.get("set-cookie").split(";")[0];
  for (const route of [
    "/canvas?workspace=" + state.enterprise,
    "/api/account",
    "/api/canvas/text-nodes",
    "/api/canvas/workflow-import",
    "/api/canvas/node-settings",
    "/api/video/assets",
    "/api/video/media-jobs",
    "/api/canvas/video-nodes",
    "/api/canvas/director-nodes",
    "/api/canvas/character-nodes",
    "/api/canvas/scene-nodes",
    "/api/canvas/audio-nodes",
    "/api/canvas/timeline-nodes",
    "/api/canvas/comfy-nodes",
    "/api/video/tasks",
    "/api/canvas/image-tasks",
  ]) {
    const response = await fetch("http://127.0.0.1:14991" + route, {
      headers: { cookie, "x-naumi-workspace": state.enterprise },
    });
    await response.arrayBuffer();
    if (!response.ok)
      throw Error(
        "Actual route warmup failed " + route + " " + response.status,
      );
  }
  browser = await chromium.launch({ headless: true });
}
async function account(actor, width = 1440) {
  const context = await browser.newContext({
      viewport: { width, height: 1000 },
    }),
    page = await context.newPage();
  pages.push(page);
  page.on("pageerror", (e) => {
    failures.push(e.message);
    events.push("PAGEERROR " + e.message);
  });
  page.on("requestfailed", (r) =>
    events.push("REQUEST_FAILED " + r.url() + " " + r.failure()?.errorText),
  );
  page.on("console", (m) => {
    if (m.type() === "error") events.push("CONSOLE_ERROR " + m.text());
  });
  page.on("request", (r) => {
    if (r.url().includes("/api/shared-assets"))
      events.push(r.method() + " " + r.url());
  });
  await page.goto("http://127.0.0.1:14990/session?actor=" + actor, {
    timeout: 90000,
  });
  await page
    .getByRole("heading", { name: "企业素材库", exact: true })
    .waitFor();
  await page
    .getByLabel("当前企业", { exact: true })
    .waitFor({ timeout: 90000 });
  await page
    .getByText("正在读取素材…", { exact: true })
    .waitFor({ state: "hidden", timeout: 90000 });
  return page;
}
async function collection(page, name, group) {
  await page
    .getByRole("button", { name: "新建素材集", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "新建素材集", exact: true });
  await dialog.getByLabel("素材集名称").fill(name);
  if (group) {
    await dialog.getByLabel("共享范围", { exact: true }).selectOption("groups");
    await dialog.getByText(group, { exact: true }).click();
  }
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByRole("button", { name, exact: true }).waitFor();
}
async function upload(page, title, file) {
  await page.getByRole("button", { name: "上传", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "上传素材", exact: true });
  await dialog.getByLabel("素材名称", { exact: true }).fill(title);
  await dialog.getByLabel("上传素材图片").setInputFiles(file);
  await dialog.getByText("同时保存配方", { exact: true }).click();
  await dialog.getByLabel("素材配方").fill("柔和光线的产品摄影，保留主体");
  await dialog.getByRole("button", { name: "入库", exact: true }).click();
  await dialog.waitFor({ state: "hidden", timeout: 30000 });
  await page.getByRole("button", { name: title, exact: true }).waitFor();
}
(async () => {
  await boot();
  const owner = await account("owner");
  await collection(owner, "品牌素材");
  await upload(owner, "精华瓶", path.join(out, "product.png"));
  await owner.getByRole("img", { name: "精华瓶", exact: true }).waitFor();
  pass(
    "Owner creates collection and publishes transparent original with explicit recipe",
  );
  await owner.screenshot({
    path: path.join(out, "01-owner-library.png"),
    fullPage: true,
  });
  await collection(owner, "运营专属", "运营");
  await owner.getByRole("button", { name: "运营专属", exact: true }).click();
  await upload(owner, "运营内部图", path.join(out, "product.png"));
  const member = await account("member");
  await member.getByRole("button", { name: "精华瓶", exact: true }).waitFor();
  assert.equal(
    await member.getByRole("button", { name: "运营专属", exact: true }).count(),
    0,
  );
  assert.equal(
    await member
      .getByRole("button", { name: "运营内部图", exact: true })
      .count(),
    0,
  );
  pass(
    "Another real account sees organization assets, not another group collection or image",
  );
  await member.getByLabel("搜索企业素材").fill("精华");
  await member.getByRole("button", { name: "精华瓶", exact: true }).waitFor();
  await member.getByRole("button", { name: "收藏素材", exact: true }).click();
  await member.getByRole("button", { name: "取消收藏", exact: true }).waitFor();
  await member.getByRole("button", { name: "收藏", exact: true }).click();
  await member.getByRole("button", { name: "精华瓶", exact: true }).waitFor();
  pass("Member search and favorite survive actual API writes");
  // Lose only the first adoption response after the real server committed, then
  // reload and resume through the original sessionStorage operation identity.
  let lost = false;
  await member.route("**/api/shared-assets/adopt?**", async (route) => {
    if (lost) return route.continue();
    lost = true;
    await route.fetch();
    await route.abort("failed");
  });
  await member.getByLabel("选择精华瓶").check();
  await member
    .getByRole("button", { name: "添加到新画布", exact: true })
    .click();
  await member
    .getByRole("button", { name: "重试原操作", exact: true })
    .waitFor();
  const before = await (await fetch("http://127.0.0.1:14990/state")).json(),
    count = before.adoptions.length;
  assert.equal(count, 1);
  await member.unroute("**/api/shared-assets/adopt?**");
  await member.reload();
  await member
    .getByRole("button", { name: "继续原取用", exact: true })
    .waitFor();
  await member.getByRole("button", { name: "继续原取用", exact: true }).click();
  await member.waitForURL("**/canvas?project=**", { timeout: 90000 });
  await member.getByLabel("创作工作空间").waitFor();
  assert.equal(
    await member.getByLabel("创作工作空间").inputValue(),
    before.enterprise,
  );
  const receipt = before.adoptions[0],
    nodeId = receipt.node_id;
  await member
    .locator('.react-flow__node[data-id="' + nodeId + '"]')
    .waitFor({ timeout: 90000 });
  const after = await (await fetch("http://127.0.0.1:14990/state")).json();
  assert.equal(after.adoptions.length, count);
  pass(
    "Lost real HTTP ACK, page reload, original-operation recovery and enterprise Canvas display without duplicate",
  );
  await member.screenshot({
    path: path.join(out, "02-member-canvas.png"),
    fullPage: true,
  });
  // Reopen the actual Canvas library drawer and add the same asset directly.
  await member.getByTestId("canvas-add-node-button").click();
  await member.getByText("从素材库添加", { exact: true }).click();
  await member.getByTestId("canvas-asset-library").waitFor();
  await member.getByLabel("选择精华瓶").check();
  await member
    .getByRole("button", { name: "添加到当前画布", exact: true })
    .click();
  await member.getByTestId("canvas-asset-library").waitFor({ state: "hidden" });
  const inserted = await (await fetch("http://127.0.0.1:14990/state")).json();
  assert.equal(inserted.adoptions.length, 2);
  assert.equal(inserted.adoptions[1].project_key, receipt.project_key);
  pass("Actual Canvas drawer inserts into the existing tenant project");
  await member.getByRole("button", { name: "适应视图", exact: true }).click();
  await member
    .locator('.react-flow__node[data-id="' + nodeId + '"]')
    .click({ position: { x: 80, y: 70 } });
  await member.getByRole("button", { name: "企业素材", exact: true }).click();
  await member.getByTestId("canvas-asset-library").waitFor();
  assert.equal(
    await member
      .getByRole("button", { name: "继续原取用", exact: true })
      .count(),
    0,
  );
  await member.getByLabel("选择精华瓶").check();
  await member.getByRole("button", { name: "用作参考", exact: true }).click();
  await member.getByTestId("canvas-asset-library").waitFor({ state: "hidden" });
  const referenceState = await (
    await fetch("http://127.0.0.1:14990/state")
  ).json();
  const referenceId = referenceState.adoptions.at(-1).node_id;
  assert(
    referenceState.prompts
      .find((v) => v.node_id === nodeId)
      .document.activeKeys.includes("node:" + referenceId),
  );
  pass(
    "Real reference picker freezes a managed tenant copy and persists its prompt reference",
  );
  await member
    .locator('.react-flow__node[data-id="' + nodeId + '"]')
    .click({ button: "right", position: { x: 80, y: 70 } });
  await member.getByText("存入企业素材库", { exact: true }).click();
  const sourcePublisher = member.getByRole("dialog", {
    name: "作品入库",
    exact: true,
  });
  await sourcePublisher
    .getByLabel("素材名称", { exact: true })
    .fill("成员作品");
  await sourcePublisher
    .getByRole("button", { name: "入库", exact: true })
    .click();
  await sourcePublisher.waitFor({ state: "hidden" });
  await member.getByRole("button", { name: "成员作品", exact: true }).waitFor();
  await member.getByLabel("关闭素材库", { exact: true }).click();
  pass(
    "Selected Canvas node publishes only the explicit owned work through the shared publisher",
  );

  await owner.getByRole("button", { name: "全部素材", exact: true }).click();
  await owner.getByRole("button", { name: "精华瓶", exact: true }).click();
  let detail = owner.getByRole("dialog", { name: "精华瓶", exact: true });
  await detail.getByRole("img", { name: "精华瓶", exact: true }).waitFor();
  await detail.getByRole("button", { name: "编辑信息", exact: true }).click();
  await detail.getByLabel("修改素材标签").fill("品牌, 护肤");
  await detail.getByRole("button", { name: "保存信息", exact: true }).click();
  await detail.waitFor({ state: "hidden" });
  await owner.getByRole("button", { name: "精华瓶", exact: true }).click();
  detail = owner.getByRole("dialog", { name: "精华瓶", exact: true });
  await detail.getByRole("button", { name: "发布新版", exact: true }).click();
  const publish = owner.getByRole("dialog", {
    name: "发布新版本",
    exact: true,
  });
  await publish
    .getByLabel("上传素材图片")
    .setInputFiles(path.join(out, "product-v2.png"));
  await publish.getByRole("button", { name: "入库", exact: true }).click();
  await publish.waitFor({ state: "hidden" });
  await owner.getByRole("button", { name: "精华瓶", exact: true }).click();
  detail = owner.getByRole("dialog", { name: "精华瓶", exact: true });
  await detail.getByLabel("素材版本").selectOption({ label: "版本 1" });
  await detail.getByRole("img", { name: "精华瓶", exact: true }).waitFor();
  const downloadPromise = owner.waitForEvent("download");
  await detail.getByRole("button", { name: "下载原图", exact: true }).click();
  const download = await downloadPromise;
  await download.saveAs(path.join(out, "downloaded-original.png"));
  assert.deepEqual(
    await fs.readFile(path.join(out, "downloaded-original.png")),
    await fs.readFile(path.join(out, "product.png")),
  );
  pass(
    "Metadata edit, immutable new version and selected old-version original download",
  );
  await member
    .locator('.react-flow__node[data-id="' + nodeId + '"]')
    .click({ position: { x: 80, y: 70 } });
  await member.getByRole("button", { name: "企业素材", exact: true }).click();
  await member
    .getByRole("button", { name: "更新所选图片", exact: true })
    .waitFor();
  await member
    .getByRole("button", { name: "更新所选图片", exact: true })
    .click();
  await member.getByTestId("canvas-asset-library").waitFor({ state: "hidden" });
  const updatedState = await (
      await fetch("http://127.0.0.1:14990/state")
    ).json(),
    updatedNode = updatedState.nodes.find((v) => v.id === nodeId);
  assert(updatedNode.canvas_image_version.id.startsWith("shared-asset:"));
  assert.equal(
    updatedNode.image_url,
    before.nodes.find((v) => v.id === nodeId).image_url,
  );
  assert.equal(
    updatedState.adoptions.filter((v) => v.node_id === nodeId).length,
    2,
  );
  await member.keyboard.press("Control+z");
  let undone = false;
  for (let i = 0; i < 40; i++) {
    const state = await (await fetch("http://127.0.0.1:14990/state")).json();
    if (
      state.nodes.find((v) => v.id === nodeId).canvas_image_version?.id ===
      "initial"
    ) {
      undone = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert(
    undone,
    "Canvas native undo must restore the previous displayed version",
  );
  pass(
    "Explicit selected-node update and actual Canvas undo keep original and other nodes intact",
  );
  await member.screenshot({
    path: path.join(out, "04-canvas-updated-history.png"),
    fullPage: true,
  });

  await detail.getByRole("button", { name: "撤下", exact: true }).click();
  await detail.waitFor({ state: "hidden" });
  await owner.getByLabel("素材状态").selectOption("archived");
  await owner.getByRole("button", { name: "精华瓶", exact: true }).click();
  detail = owner.getByRole("dialog", { name: "精华瓶", exact: true });
  await detail.getByRole("button", { name: "恢复", exact: true }).click();
  await detail.waitFor({ state: "hidden" });
  await owner.getByLabel("素材状态").selectOption("active");
  await owner.getByRole("button", { name: "精华瓶", exact: true }).waitFor();
  pass("Owner archive and restore through real UI");
  await member.goto("http://127.0.0.1:14991/assets");
  await member.getByRole("button", { name: "精华瓶", exact: true }).waitFor();
  await member.setViewportSize({ width: 390, height: 844 });
  await member.getByRole("img", { name: "精华瓶", exact: true }).waitFor();
  assert(
    await member.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await member.screenshot({
    path: path.join(out, "03-mobile-library.png"),
    fullPage: true,
  });
  pass("390px real member library layout has no horizontal overflow");
  assert.deepEqual(failures, []);
  await fs.writeFile(
    path.join(out, "BROWSER_REPORT.json"),
    JSON.stringify(
      {
        status: "PASS",
        checks,
        realNext: true,
        realPostgres: true,
        realNativeSessions: true,
        routeMocks: false,
        lostAckTransportOnly: true,
        pageErrors: failures,
        supplierCalls: 0,
      },
      null,
      2,
    ),
  );
  console.log(
    "SHARED_ASSET_BROWSER=PASS CHECKS=" +
      checks +
      " REAL_NEXT=YES REAL_PG=YES SUPPLIER_CALLS=0",
  );
})()
  .catch(async (e) => {
    console.error(e);
    for (const [i, page] of pages.entries())
      await page
        .screenshot({
          path: path.join(out, "failure-" + i + ".png"),
          fullPage: true,
        })
        .catch(() => {});
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    if (fixture) {
      try {
        await fetch("http://127.0.0.1:14990/shutdown");
        await new Promise((resolve) => fixture.once("exit", resolve));
      } catch (e) {
        fixture.kill();
        process.exitCode = 1;
        events.push("FIXTURE_CLEANUP_FAILED " + String(e));
      }
    }
    await fs.writeFile(path.join(out, "BROWSER_TRACE.txt"), events.join("\n"));
  });
