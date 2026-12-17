const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert/strict");
const crypto = require("crypto");
const { build } = require("esbuild");
const { chromium } = require("playwright");

const root = process.cwd();
const out = path.resolve(process.env.AGENT_IMAGE_UI_EVIDENCE || "output/agent-image-delivery-ui");
const baseline = process.argv.includes("--baseline");

async function bundleNode(entryRel, name) {
  const outfile = path.join(out, `${name}.cjs`);
  await build({
    absWorkingDir: root,
    nodePaths: [path.join(root, "node_modules")],
    entryPoints: [path.join(root, entryRel)],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile,
    tsconfig: path.join(root, "tsconfig.json"),
    plugins: [{
      name: "server-only-noop",
      setup(b) {
        b.onResolve({ filter: /^server-only$/ }, () => ({ path: "server-only", namespace: "noop" }));
        b.onLoad({ filter: /.*/, namespace: "noop" }, () => ({ loader: "js", contents: "" }));
      },
    }],
    logLevel: "silent",
  });
  return require(outfile);
}

async function runDomainChecks() {
  const { sanitizeAgentMarkdownImages } = await bundleNode("src/lib/agent/markdown-images.ts", "markdown-images");
  const { agentMediaUrl, extractMarkdownImageDestination } = await bundleNode("src/lib/agent/media-policy.ts", "media-policy");
  const { AgentHarness, PublicOutputBuffer } = await bundleNode("src/lib/agent/harness.ts", "harness");
  const checks = [];

  const prevOrigin = process.env.INTERNAL_APP_ORIGIN;
  process.env.INTERNAL_APP_ORIGIN = "http://127.0.0.1:3000";
  try {
    // 1. Existing valid bare URL stays intact
    assert.equal(
      sanitizeAgentMarkdownImages("![复古包装](/media/image-delivery/job-1/a.png)"),
      "![复古包装](/media/image-delivery/job-1/a.png)"
    );
    checks.push("bare-media-url-preserved");

    if (baseline) {
      // Confirm baseline reproduces the exact regressions:
      assert.equal(
        sanitizeAgentMarkdownImages('![京都玄朴堂](/media/image-delivery/job-1/a.png "方向一")'),
        "[京都玄朴堂]"
      );
      assert.equal(agentMediaUrl("/media/a.png", "http://127.0.0.1:3000/"), "");
      checks.push("baseline-repro-title-and-trailing-slash-rejected");
    } else {
      // 2. Trailing slash in origin normalized
      assert.equal(agentMediaUrl("/media/a.png", "http://127.0.0.1:3000/"), "/media/a.png");
      process.env.INTERNAL_APP_ORIGIN = "http://127.0.0.1:3000/";
      assert.equal(
        sanitizeAgentMarkdownImages("![图1](/media/image-delivery/job-1/a.png)"),
        "![图1](/media/image-delivery/job-1/a.png)"
      );
      process.env.INTERNAL_APP_ORIGIN = "http://127.0.0.1:3000";
      checks.push("origin-trailing-slash-normalized");

      // 3. Standard Markdown optional titles, angle brackets, surrounding spaces
      assert.equal(
        sanitizeAgentMarkdownImages('![京都玄朴堂](/media/image-delivery/job-1/a.png "方向一")'),
        "![京都玄朴堂](/media/image-delivery/job-1/a.png)"
      );
      assert.equal(
        sanitizeAgentMarkdownImages("![京都玄朴堂](/media/image-delivery/job-1/a.png '方向一')"),
        "![京都玄朴堂](/media/image-delivery/job-1/a.png)"
      );
      assert.equal(
        sanitizeAgentMarkdownImages("![京都玄朴堂](</media/image-delivery/job-1/a.png>)"),
        "![京都玄朴堂](/media/image-delivery/job-1/a.png)"
      );
      assert.equal(
        sanitizeAgentMarkdownImages('![京都玄朴堂]( </media/image-delivery/job-1/a.png> "方向一" )'),
        "![京都玄朴堂](/media/image-delivery/job-1/a.png)"
      );
      assert.equal(
        sanitizeAgentMarkdownImages("![京都玄朴堂]( /media/image-delivery/job-1/a.png )"),
        "![京都玄朴堂](/media/image-delivery/job-1/a.png)"
      );
      checks.push("markdown-title-and-angle-brackets-canonicalized");

      // 4. Streaming PublicOutputBuffer chunk boundaries
      const sample = '方向一\n![京都玄朴堂](/media/image-delivery/job-1/a.png "方向一")\n结束';
      const expected = "方向一\n![京都玄朴堂](/media/image-delivery/job-1/a.png)\n结束";
      const h = new AgentHarness("owner@example.test", "ag-stream-img");
      for (let cut = 1; cut < sample.length; cut++) {
        let outText = "";
        const buf = new PublicOutputBuffer(h, t => { outText += t; });
        buf.push(sample.slice(0, cut));
        buf.push(sample.slice(cut));
        buf.finish();
        assert.equal(outText, expected, `chunk cut=${cut}`);
      }
      checks.push("streaming-buffer-all-cut-points-consistent");

      // 5. Security invariants MUST remain strictly blocked
      const blocked = [
        ["![t](https://evil.test/a.png)", "[t]"],
        ['![t](https://evil.test/a.png "title")', "[t]"],
        ["![t](//evil.test/a.png)", "[t]"],
        ["![t](javascript:alert(1))", "[t])"],
        ["![t](javascript:void)", "[t]"],
        ["![t](data:image/svg+xml,bad)", "[t]"],
        ["![t](/media/a.png?token=abc)", "[t]"],
        ['![t](/media/a.png?token=abc "ok")', "[t]"],
        ["![t](/media/../secret.png)", "[t]"],
        ["![t](/api/admin/settings)", "[t]"],
        ["![t](/media/a.png unquoted-junk)", "[t]"],
        ["![t](</media/a.png> unquoted-junk)", "[t]"],
        ['![t](/media/a.png "foo\\")', "[t]"],
        ['![t](/media/a.png "\\")', "[t]"],
        ["![t][ref1]", "[t]"],
        ["![t][]", "[t]"],
      ];
      for (const [expr, expectedOut] of blocked) {
        assert.equal(sanitizeAgentMarkdownImages(expr), expectedOut, `must block: ${expr}`);
      }
      checks.push("security-invariants-preserved");

      // 6. Linear time on pathological unmatched openers
      const t0 = performance.now();
      const pathological = "![".repeat(32768);
      assert.equal(sanitizeAgentMarkdownImages(pathological), pathological);
      assert.ok(performance.now() - t0 < 500, "linear time bound");
      checks.push("linear-time-unmatched-openers");

      // 7. 12,000-sample differential fuzz matching verify-capacity-agent-streams.cjs
      const diffHarness = new AgentHarness("owner@fixture.test", "ag-diff");
      const refSanitize = text =>
        text
          .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_full, alt, body) => {
            const dest = extractMarkdownImageDestination(body);
            const ok = dest ? agentMediaUrl(dest, process.env.INTERNAL_APP_ORIGIN) : "";
            return ok ? `![${alt}](${ok})` : `[${alt || "图片"}]`;
          })
          .replace(/!\[([^\]]*)\]\[[^\]]*\]/g, (_full, alt) => `[${alt || "图片"}]`);
      const fuzzSamples = [
        "![a](/media/a.png)",
        "![a](https://outside.invalid/a.png)",
        "![]()",
        "![][ref]",
        "![a![b](x)",
        "![a](x ![b](y)",
        "![a]wrong![b](x)",
        "![a](![b][ref])",
        "保留 “原文”\n\n![商品图](/media/a.png)",
      ];
      let seed = 169029;
      const parts = ["![", "]", "[", "(", ")", "x", "\n", "中文", "/media/a.png", "https://outside.invalid/x", " ", '"', "'", "<", ">", "\\"];
      for (let i = 0; i < 12000; i++) {
        let t = "";
        for (let j = 0; j < 12; j++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          t += parts[seed % parts.length];
        }
        fuzzSamples.push(t);
      }
      for (const sampleText of fuzzSamples) {
        assert.equal(diffHarness.publicText(sampleText, false), refSanitize(sampleText), `diff mismatch on ${JSON.stringify(sampleText)}`);
      }
      checks.push("differential-fuzz-12009-samples");
    }
  } finally {
    if (prevOrigin === undefined) delete process.env.INTERNAL_APP_ORIGIN;
    else process.env.INTERNAL_APP_ORIGIN = prevOrigin;
  }
  return checks;
}

async function runBrowserChecks() {
  const entry = path.join(out, "browser-entry.tsx");
  fs.writeFileSync(entry, `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { CreationMessage, CreationImageViewer } from "@/components/home/creation-message";
import { activateBrowserImages } from "@/lib/browser-image-cache";
import styles from "@/components/home/creation-workbench.module.css";

activateBrowserImages("fixture");

const IMG1 = "/media/image-delivery/job-c75e89f1/3d1a.webp";
const IMG2 = "/media/image-delivery/job-3d444927/f1fe.webp";
const IMG3 = "/media/image-delivery/job-inline/inline.webp";
const IMG4 = "/media/image-delivery/job-old/old.webp";

function App() {
  const [preview, setPreview] = useState("");
  const [staged, setStaged] = useState<{ prompt: string; refs: string[] } | null>(null);
  const [pendingCase, setPendingCase] = useState(true);
  const port: any = {
    busy: false,
    unavailable: false,
    resolveArtwork: async () => "art-fixture",
    stage: (prompt: string, refs: string[]) => setStaged({ prompt, refs }),
    regenerate: () => {},
  };

  return (
    <div className={styles.root} data-creation-view="chat">
      <main style={{ maxWidth: 820, margin: "24px auto", padding: "0 20px", display: "grid", gap: 36 }}>
        <section data-testid="case-production-missing">
          <h2>Case A: Completed message with sanitized [alt] and 2 step outputs</h2>
          <CreationMessage
            previous={{ role: "user", content: "品牌是：京都玄朴堂，给我做一个包装设计我看看" }}
            message={{
              role: "assistant",
              pending: false,
              content: "两个方向的设计稿已经出来了：\\n\\n**方向一｜港式复古药房 · 红金纸盒**\\n[京都玄朴堂 肩周贴 港式复古红金包装]\\n\\n**方向二｜港式霓虹现代款 · 外盒＋内铝箔袋组合**\\n[京都玄朴堂 肩周贴 港式霓虹款包装]\\n\\n这轮消耗 20 积分。",
              steps: [
                { id: "c1", tool: "list_image_models", kind: "tool", status: "done", summary: "已读取当前图片模型能力" },
                { id: "c2", tool: "get_balance", kind: "tool", status: "done", summary: "工具执行完成" },
                { id: "c3", tool: "generate_image", kind: "tool", status: "done", summary: "图像完成，产出2张，消耗20积分", outputs: [IMG1, IMG2] },
              ],
            }}
            port={port}
            onPreview={setPreview}
          />
          <div data-testid="staged-output">{staged ? JSON.stringify(staged) : ""}</div>
        </section>

        <section data-testid="case-no-dup-inline-and-block">
          <h2>Case B: Inline + block markdown images already present (no duplicates)</h2>
          <CreationMessage
            previous={{ role: "user", content: "生成两张包装图" }}
            message={{
              role: "assistant",
              pending: false,
              content: "方向一：![方向一](" + IMG3 + ")\\n\\n![方向二](" + IMG2 + ")",
              steps: [
                { id: "b1", tool: "generate_image", kind: "tool", status: "done", summary: "图像完成，产出2张", outputs: [IMG3, IMG2] },
              ],
            }}
            port={port}
            onPreview={setPreview}
          />
        </section>

        <section data-testid="case-readonly-not-dumped">
          <h2>Case C: Read-only list_my_artworks outputs are not dumped</h2>
          <CreationMessage
            previous={{ role: "user", content: "看看我最近的作品" }}
            message={{
              role: "assistant",
              pending: false,
              content: "你最近有 1 个作品，可在我的作品中查看。",
              steps: [
                { id: "r1", tool: "list_my_artworks", kind: "tool", status: "done", summary: "返回 1 个作品", outputs: [IMG4] },
              ],
            }}
            port={port}
            onPreview={setPreview}
          />
        </section>

        <section data-testid="case-partial-fallback">
          <h2>Case D: 1 image in markdown + 1 missing in step.outputs</h2>
          <CreationMessage
            previous={{ role: "user", content: "出两版图" }}
            message={{
              role: "assistant",
              pending: false,
              content: "第一版：\\n![第一版](" + IMG1 + ")\\n\\n第二版：[第二版]",
              steps: [
                { id: "p1", tool: "generate_image", kind: "tool", status: "done", summary: "图像完成，产出2张", outputs: [IMG1, IMG2] },
              ],
            }}
            port={port}
            onPreview={setPreview}
          />
        </section>

        <section data-testid="case-pending-transition">
          <h2>Case E: Pending to settled transition keeps decoded image DOM</h2>
          <button type="button" data-testid="finish-pending" onClick={() => setPendingCase(false)}>完成本轮</button>
          <CreationMessage
            previous={{ role: "user", content: "流式完成测试" }}
            message={{
              role: "assistant",
              pending: pendingCase,
              content: "已完成，请查看设计稿。",
              steps: [
                { id: "t1", tool: "generate_image", kind: "tool", status: "done", summary: "图像完成，产出1张", outputs: [IMG1] },
              ],
            }}
            port={port}
            onPreview={setPreview}
          />
        </section>
      </main>
      {preview && <CreationImageViewer url={preview} onClose={() => setPreview("")} />}
    </div>
  );
}

createRoot(document.getElementById("app")!).render(<App />);
`);

  await build({
    absWorkingDir: root,
    nodePaths: [path.join(root, "node_modules")],
    entryPoints: [entry],
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    outfile: path.join(out, "app.js"),
    loader: { ".css": "local-css", ".woff2": "empty", ".woff": "empty", ".ttf": "empty" },
    tsconfig: path.join(root, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"development"' },
    banner: { js: "var process={env:{},browser:true};" },
    plugins: [
      {
        name: "router-boundary",
        setup(b) {
          b.onResolve({ filter: /^@\/lib\/desktop\/navigation$/ }, () => ({ path: "router", namespace: "fixture" }));
          b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ loader: "js", contents: "export function useWorkspaceRouter(){return {push(){}}}" }));
        },
      },
    ],
    logLevel: "silent",
  });

  const imgBytesA = fs.readFileSync(path.join(root, "public/demos/workbench-v2/retouch-before.webp"));
  const imgBytesB = fs.readFileSync(path.join(root, "public/demos/workbench-v2/retouch-after.webp"));
  const mediaMap = {
    "/media/image-delivery/job-c75e89f1/3d1a.webp": imgBytesA,
    "/media/image-delivery/job-3d444927/f1fe.webp": imgBytesB,
    "/media/image-delivery/job-inline/inline.webp": imgBytesA,
    "/media/image-delivery/job-old/old.webp": imgBytesB,
  };
  const mediaCalls = {};
  const errors = [];
  let server;
  let browser;
  try {
    server = http.createServer(async (req, res) => {
      if (req.url === "/api/media/image-cache") {
        let raw = "";
        for await (const part of req) raw += part;
        const sources = JSON.parse(raw).sources;
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({
          account: "fixture",
          results: Object.fromEntries(sources.map(source => {
            const bytes = mediaMap[source];
            if (!bytes) return [source, null];
            const digest = crypto.createHash("sha256").update(bytes).digest("hex");
            return [source, { account: "fixture", source, version: digest, fetchUrl: source, bytes: bytes.length, contentType: "image/webp" }];
          })),
        }));
      }
      if (mediaMap[req.url]) {
        mediaCalls[req.url] = (mediaCalls[req.url] || 0) + 1;
        res.setHeader("content-type", "image/webp");
        return res.end(mediaMap[req.url]);
      }
      if (req.url === "/app.js" || req.url === "/app.css") {
        res.setHeader("content-type", req.url.endsWith(".js") ? "text/javascript" : "text/css");
        return res.end(fs.readFileSync(path.join(out, req.url.slice(1))));
      }
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><style>body{margin:0;background:#fff;color:#24272d;font:14px Arial,"Microsoft YaHei"}</style><div id="app"></div><script src="/app.js"></script>');
    });
    await new Promise(r => server.listen(0, "127.0.0.1", r));

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", r => (new URL(r.request().url()).hostname === "127.0.0.1" ? r.continue() : r.abort()));
    await page.goto("http://127.0.0.1:" + server.address().port);

    // Wait for Case B images (always present in baseline & fixed) to decode
    await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('[data-testid="case-no-dup-inline-and-block"] img')];
      return imgs.length === 2 && imgs.every(img => img.naturalWidth > 0 && img.src.startsWith("blob:"));
    });
    await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('[data-testid="case-pending-transition"] img')];
      return imgs.length === 1 && imgs.every(img => img.naturalWidth > 0 && img.src.startsWith("blob:"));
    });

    const checks = [];
    if (baseline) {
      const countA = await page.locator('[data-testid="case-production-missing"] img').count();
      assert.equal(countA, 0, "Baseline should reproduce 0 rendered images in Case A");
      await page.locator('[data-testid="finish-pending"]').click();
      const countEAfter = await page.locator('[data-testid="case-pending-transition"] img').count();
      assert.equal(countEAfter, 0, "Baseline should reproduce image vanishing after pending->false");
      await page.locator('[data-testid="case-production-missing"]').screenshot({ path: path.join(out, "before-case-a.png") });
      await page.screenshot({ path: path.join(out, "before-full.png"), fullPage: true });
      checks.push("baseline-reproduced-missing-images-case-a-and-case-e");
    } else {
      // Wait for Case A's 2 recovered images to decode
      await page.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('[data-testid="case-production-missing"] img')];
        return imgs.length === 2 && imgs.every(img => img.naturalWidth > 0 && img.src.startsWith("blob:"));
      });
      checks.push("case-a-recovers-2-decoded-images-when-markdown-sanitized");

      // Click first recovered image -> lightbox opens and closes
      await page.locator('[data-testid="case-production-missing"] button[aria-label="放大查看图片"]').first().click();
      await page.getByRole("dialog", { name: "图片预览" }).waitFor();
      await page.getByRole("button", { name: "关闭图片预览" }).click();
      checks.push("case-a-lightbox-preview-works");

      // Click 重新编辑 -> stages the first recovered generated image
      await page.locator('[data-testid="case-production-missing"] button', { hasText: "重新编辑" }).click();
      const staged = JSON.parse(await page.locator('[data-testid="staged-output"]').textContent());
      assert.deepEqual(staged.refs, ["/media/image-delivery/job-c75e89f1/3d1a.webp"]);
      checks.push("case-a-reedit-stages-recovered-image");

      // Case B: inline + block images -> exactly 2, NO duplicates
      const countB = await page.locator('[data-testid="case-no-dup-inline-and-block"] img').count();
      assert.equal(countB, 2, "Case B must render exactly 2 images without duplicates");
      checks.push("case-b-zero-duplicates-inline-and-block");

      // Case C: list_my_artworks -> 0 images
      const countC = await page.locator('[data-testid="case-readonly-not-dumped"] img').count();
      assert.equal(countC, 0, "Case C must not dump read-only list_my_artworks outputs");
      checks.push("case-c-readonly-outputs-not-dumped");

      // Case D: 1 in markdown + 1 missing -> exactly 2 decoded images
      await page.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('[data-testid="case-partial-fallback"] img')];
        return imgs.length === 2 && imgs.every(img => img.naturalWidth > 0 && img.src.startsWith("blob:"));
      });
      checks.push("case-d-partial-fallback-renders-exact-2-images");

      // Case E: pending=true -> pending=false keeps exact same <img> DOM node!
      await page.evaluate(() => {
        window.__caseEImg = document.querySelector('[data-testid="case-pending-transition"] img');
      });
      await page.locator('[data-testid="finish-pending"]').click();
      await page.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('[data-testid="case-pending-transition"] img')];
        return imgs.length === 1 && imgs[0] === window.__caseEImg && imgs[0].naturalWidth > 0;
      });
      checks.push("case-e-pending-to-settled-keeps-same-img-dom");

      // Capture AFTER screenshots
      await page.locator('[data-testid="case-production-missing"]').screenshot({ path: path.join(out, "after-case-a.png") });
      await page.screenshot({ path: path.join(out, "after-full.png"), fullPage: true });
    }

    assert.deepEqual(errors, []);
    return { checks, mediaCalls, errors };
  } finally {
    await browser?.close();
    if (server) await new Promise(r => server.close(r));
  }
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const domainChecks = await runDomainChecks();
  const browserResult = await runBrowserChecks();
  const report = {
    mode: baseline ? "baseline" : "verified",
    domainChecks,
    browserChecks: browserResult.checks,
    mediaCalls: browserResult.mediaCalls,
    errors: browserResult.errors,
    supplierCalls: 0,
  };
  fs.writeFileSync(path.join(out, baseline ? "BASELINE.json" : "RESULT.json"), JSON.stringify(report, null, 2));
  console.log(`AGENT_IMAGE_DELIVERY_UI=${baseline ? "BASELINE_REPRODUCED" : "PASS"} domain=${domainChecks.length} browser=${browserResult.checks.length} errors=0 supplier_calls=0`);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
