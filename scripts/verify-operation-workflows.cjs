const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const esbuild = require("esbuild");

const root = path.resolve(process.cwd());
let checks = 0;
function check(name, cond) {
  assert.ok(cond, name);
  checks++;
}

async function main() {
  const tmpFile = path.join(os.tmpdir(), `naumi-ops-workflows-${process.pid}.cjs`);
  esbuild.buildSync({
    stdin: {
      contents: `
        export * from "./src/lib/canvas/operation-workflows";
        export { projectCanvasScene } from "./src/lib/canvas/scene-projection";
        export { createCanvasLocalImageEdits } from "./src/lib/canvas/local-image-edits";
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: tmpFile,
  });

  const mod = require(tmpFile);
  fs.unlinkSync(tmpFile);

  const presets = mod.OPERATION_WORKFLOW_PRESETS;
  check("eight-uniform-operation-workflows", Array.isArray(presets) && presets.length === 8);

  const ids = new Set();
  for (const preset of presets) {
    check(`unique-id-${preset.id}`, !ids.has(preset.id));
    ids.add(preset.id);
    check(`lookup-${preset.id}`, mod.operationWorkflowById(preset.id)?.id === preset.id);
    check(
      `cover-exists-${preset.id}`,
      preset.coverImage.startsWith("/") && fs.existsSync(path.join(root, "public", preset.coverImage.slice(1)))
    );
    check(
      `before-exists-${preset.id}`,
      typeof preset.beforeImage === "string" &&
        preset.beforeImage.startsWith("/") &&
        preset.beforeImage !== preset.coverImage &&
        fs.existsSync(path.join(root, "public", preset.beforeImage.slice(1)))
    );
    check(
      `compare-tags-and-summary-${preset.id}`,
      typeof preset.beforeTag === "string" &&
        preset.beforeTag.trim().length > 0 &&
        typeof preset.afterTag === "string" &&
        preset.afterTag.trim().length > 0 &&
        typeof preset.summary === "string" &&
        preset.summary.trim().length >= 16
    );
    const fullText = JSON.stringify(preset);
    check(`no-apparel-copy-${preset.id}`, !/服装|试穿|穿搭|平铺衣|模特上身|去皱/.test(fullText));

    const inputKeys = new Set(preset.inputs.map((i) => i.key));
    check(`has-image-input-${preset.id}`, preset.inputs.some((i) => i.kind === "image"));
    check(`has-steps-${preset.id}`, preset.steps.length >= 2);
    for (const step of preset.steps) {
      check(`valid-ratio-${preset.id}-${step.key}`, ["1:1", "3:4", "4:3", "16:9", "9:16"].includes(step.ratio));
      check(`step-prompt-nonempty-${preset.id}-${step.key}`, step.prompt.trim().length >= 30);
      for (const src of step.sourceKeys) {
        check(`step-source-exists-${preset.id}-${step.key}-${src}`, inputKeys.has(src));
      }
    }
  }

  // Test describePresetWorkflowGroup + projectCanvasScene projection
  const samplePreset = mod.operationWorkflowById("bestseller-replicate");
  const art1 = {
    id: "art-preset-1",
    title: "我的商品图",
    category: "main",
    prompt: "",
    status: "completed",
    image: "/media/placeholder-1.png",
    source: "workflow-placeholder",
    groupId: "art-preset-1",
    canvasX: 0,
    canvasY: 0,
    width: 512,
    height: 512,
    canvasWidth: 340,
    canvasHeight: 340,
    createdAt: "2026-12-19T00:00:00Z",
  };
  const art2 = {
    ...art1,
    id: "art-preset-2",
    title: "爆款参考图",
    canvasY: 390,
  };
  const step1 = {
    id: "text-preset-1",
    projectKey: "tree:art-preset-1",
    title: "1. 爆款同款复刻主图",
    prompt: "",
    content: samplePreset.steps[0].prompt,
    status: "completed",
    canvasX: 480,
    canvasY: 0,
    width: 370,
    height: 210,
    sourceIds: ["art-preset-1", "art-preset-2"],
    targetIds: [],
    productIds: [],
    createdAt: "2026-12-19T00:00:00Z",
    updatedAt: "2026-12-19T00:00:00Z",
  };
  const manifest = {
    operationId: "11111111-1111-4111-8111-111111111111",
    projectKey: "tree:art-preset-1",
    source: "naumi-preset",
    presetId: "bestseller-replicate",
    version: "1.0.0",
    groups: [{ id: "preset-group-1", title: "爆款主图复刻", members: ["art-preset-1", "art-preset-2", "text-preset-1"] }],
    decorations: [],
    origins: [
      { id: "art-preset-1", sourceId: "product", modelLabel: "", parameters: { presetId: "bestseller-replicate", role: "input", uploadLabel: "上传我的商品图" }, groups: ["preset-group-1"], rotation: 0, flipX: false, opacity: 1 },
      { id: "art-preset-2", sourceId: "reference", modelLabel: "", parameters: { presetId: "bestseller-replicate", role: "input", uploadLabel: "上传爆款参考图" }, groups: ["preset-group-1"], rotation: 0, flipX: false, opacity: 1 },
      { id: "text-preset-1", sourceId: "replicate-hero", modelLabel: "", parameters: { presetId: "bestseller-replicate", role: "step", ratio: "1:1", stepIndex: 0 }, groups: ["preset-group-1"], rotation: 0, flipX: false, opacity: 1 },
    ],
  };

  const beforeSummary = mod.describePresetWorkflowGroup(manifest, [art1, art2], [step1]);
  check("before-fill-two-missing", beforeSummary.missingInputIds.length === 2 && beforeSummary.readyInputIds.length === 0);

  const art1Filled = { ...art1, source: "workflow-input", image: "/media/my-product.png" };
  const art2Filled = { ...art2, source: "workflow-input", image: "/media/bestseller.png" };
  const partialSummary = mod.describePresetWorkflowGroup(manifest, [art1Filled, art2], [step1]);
  check("partial-fill-one-missing", partialSummary.missingInputIds.length === 1 && partialSummary.missingInputIds[0] === "art-preset-2");

  const readySummary = mod.describePresetWorkflowGroup(manifest, [art1Filled, art2Filled], [step1]);
  check("ready-fill-zero-missing", readySummary.missingInputIds.length === 0 && readySummary.readyInputIds.length === 2);
  check("step-ratio-preserved", readySummary.stepRatios["text-preset-1"] === "1:1");

  const runCalls = [];
  const baseNodes = [
    { id: "art-preset-1", type: "art", position: { x: 0, y: 0 }, style: { width: 340, height: 340 }, data: { id: "art-preset-1", label: "我的商品图", width: 340, height: 340 } },
    { id: "art-preset-2", type: "art", position: { x: 0, y: 390 }, style: { width: 340, height: 340 }, data: { id: "art-preset-2", label: "爆款参考图", width: 340, height: 340 } },
  ];
  const projected = mod.projectCanvasScene({
    nodes: baseNodes,
    edges: [],
    active: { members: [art1Filled, art2Filled] },
    activeKey: "tree:art-preset-1",
    generationTasks: [],
    taskPositions: {},
    pendNodes: [],
    textNodes: [step1],
    videoNodes: [],
    videoTasks: [],
    works: [art1Filled, art2Filled],
    selectedId: null,
    selectedPendId: null,
    selectedTextId: null,
    multiSel: [],
    expandedTextIds: new Set(),
    locale: "zh",
    lightCanvas: true,
    nodeSettings: {},
    nodeSettingsReady: true,
    readOnly: false,
    cutoutAvailable: true,
    operations: new Set(),
    workflowManifests: [manifest],
    workflowRunSteps: (stepIds, opId) => runCalls.push({ stepIds, opId }),
    actions: {
      dimensions: () => {}, resize: () => {}, ratioRepair: () => {}, rename: () => {}, videoProcess: () => {},
      cutout: () => {}, generatePending: () => {}, videoEdit: () => {}, videoHistory: () => {}, videoCancel: () => {},
      videoPrompt: async () => {}, videoResize: () => {}, workflowFill: () => {}, workflowSelect: () => {},
    },
  });

  const groupNode = projected.displayNodes.find((n) => n.type === "workflowGroup");
  check("workflow-group-rendered", Boolean(groupNode));
  check("workflow-group-finite-dimensions", Number.isFinite(groupNode.style.width) && Number.isFinite(groupNode.style.height) && groupNode.style.height > 400);
  check("workflow-group-summary-attached", groupNode.data.presetSummary.missingInputIds.length === 0);
  groupNode.data.onRunAll();
  check("workflow-group-run-all-wired", runCalls.length === 1 && runCalls[0].stepIds[0] === "text-preset-1");

  const projectedStep = projected.displayNodes.find((n) => n.id === "text-preset-1");
  check("step-ratio-projected", projectedStep.data.workflowStepRatio === "1:1" && projectedStep.data.workflowStepReady === true);
  projectedStep.data.onWorkflowStepRun("text-preset-1");
  check("step-single-run-wired", runCalls.length === 2 && runCalls[1].stepIds.length === 1);

  const projectedInput = projected.displayNodes.find((n) => n.id === "art-preset-1");
  check("input-flag-projected", projectedInput.data.workflowInput === true && projectedInput.data.missingAsset === false);

  // Verify local-image-edits routes workflow-input to in-place ports.fill, NOT local-image-edit
  const edits = mod.createCanvasLocalImageEdits();
  const fillCalls = [];
  const notices = [];
  const scope = { account: "a@test", workspace: "personal", project: "tree:art-preset-1", key: "k", documentCurrent: () => true, viewCurrent: () => true, assertView: () => {} };
  const bound = edits.bind(scope);
  const ports = {
    writable: () => true, ready: true, locked: () => false, viewCurrent: () => true,
    merge: async () => [], history: { record: () => {} },
    fill: async (art, file) => { fillCalls.push({ id: art.id, source: art.source, name: file.name }); },
    applied: () => {}, notice: (m) => notices.push(m),
    messages: { invalidFile: "invalid", failed: "failed", filled: "filled", fillFailed: "fillFailed", saved: "saved", unknown: "unknown", missing: "missing" },
  };
  const fakeFile = { name: "new-product.png", size: 1024, type: "image/png", lastModified: 1 };
  await bound.execute(art1Filled, undefined, fakeFile, ports);
  check("workflow-input-replaces-in-place", fillCalls.length === 1 && fillCalls[0].id === "art-preset-1" && notices[0] === "filled");

  // Verify canGenerate=false disables preset run controls cleanly
  const projectedNoGen = mod.projectCanvasScene({
    nodes: baseNodes,
    edges: [],
    active: { members: [art1Filled, art2Filled] },
    activeKey: "tree:art-preset-1",
    generationTasks: [],
    taskPositions: {},
    pendNodes: [],
    textNodes: [step1],
    videoNodes: [],
    videoTasks: [],
    works: [art1Filled, art2Filled],
    selectedId: null,
    selectedPendId: null,
    selectedTextId: null,
    multiSel: [],
    expandedTextIds: new Set(),
    locale: "zh",
    lightCanvas: true,
    nodeSettings: {},
    nodeSettingsReady: true,
    readOnly: false,
    cutoutAvailable: true,
    canGenerate: false,
    operations: new Set(),
    workflowManifests: [manifest],
    workflowRunSteps: () => {},
    actions: {
      dimensions: () => {}, resize: () => {}, ratioRepair: () => {}, rename: () => {}, videoProcess: () => {},
      cutout: () => {}, generatePending: () => {}, videoEdit: () => {}, videoHistory: () => {}, videoCancel: () => {},
      videoPrompt: async () => {}, videoResize: () => {}, workflowFill: () => {}, workflowSelect: () => {},
    },
  });
  check("can-generate-false-group", projectedNoGen.displayNodes.find((n) => n.type === "workflowGroup").data.canGenerate === false);
  check("can-generate-false-step", projectedNoGen.displayNodes.find((n) => n.id === "text-preset-1").data.workflowStepCanGenerate === false);

  // Verify server contract invariants
  const createSrc = fs.readFileSync(path.join(root, "src/lib/canvas/operation-workflow-create.ts"), "utf8");
  const routeSrc = fs.readFileSync(path.join(root, "src/app/api/canvas/operation-workflows/route.ts"), "utf8");
  check("receipt-read-passes-receipt-true", createSrc.includes("bindActualCreationProject(email, result.projectKey, { tx: client, receipt: true })"));
  check("route-checks-db-enabled", routeSrc.includes("if (!dbEnabled)"));
  check("route-rethrows-team-error", routeSrc.includes("if (error instanceof TeamError) throw error"));
  check("route-validates-get-uuid", routeSrc.includes("operationWorkflowCreateRequest.shape.operationId.safeParse(operationId)"));

  // Verify creation-discovery & creation-workbench no longer embed templates/apparel
  const discoverySrc = fs.readFileSync(path.join(root, "src/components/home/creation-discovery.tsx"), "utf8");
  const workbenchSrc = fs.readFileSync(path.join(root, "src/components/home/creation-workbench.tsx"), "utf8");
  check("home-removed-templates-client", !discoverySrc.includes("TemplatesClient") && !discoverySrc.includes("id=\"templates\""));
  check("home-no-apparel-banner", !workbenchSrc.includes("服装上身"));

  console.log(`OPERATION_WORKFLOWS=PASS CHECKS=${checks} PRESETS=${presets.length} SUPPLIER=0`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
