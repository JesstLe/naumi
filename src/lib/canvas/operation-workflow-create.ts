import "server-only";
import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import type { PoolClient } from "pg";
import { getPool } from "@/platform/db/pool";
import { withTransaction } from "@/platform/db/transaction";
import { ensureSchema } from "@/lib/persistence/schema";
import { ensureCreationSchema } from "@/lib/saas/creation-schema";
import { bindActualCreationProject } from "@/lib/saas/creation-access";
import { uploadImage } from "@/lib/media-upload";
import { deleteImageByUrl } from "@/lib/object-storage/runtime";
import type { ArtworkRecord } from "@/lib/artworks/types";
import type { CanvasTextNodeRecord } from "./text-node-repository";
import { defaultNodeSettings, type CanvasNodeSettings } from "./node-settings";
import { ensureWorkflowImportSchema } from "./storage-schema";
import type { WorkflowImportResult } from "./workflow-import-contract";
import { operationWorkflowById } from "./operation-workflows";

export const operationWorkflowCreateRequest = z
  .object({
    operationId: z.string().uuid(),
    presetId: z.string().min(1).max(100),
  })
  .strict();

export type OperationWorkflowCreateResult = WorkflowImportResult & {
  presetId: string;
  projectName: string;
};

async function createPlaceholderPng(): Promise<{ bytes: Buffer; width: number; height: number }> {
  const width = 512;
  const height = 512;
  const bytes = await sharp({
    create: { width, height, channels: 4, background: "#f1f5f9" },
  })
    .png()
    .toBuffer();
  return { bytes, width, height };
}

async function presetReceiptTx(
  client: PoolClient,
  email: string,
  operationId: string,
  fingerprint?: string
): Promise<OperationWorkflowCreateResult | null> {
  const prior = await client.query(
    "SELECT fingerprint, result FROM app_canvas_workflow_imports WHERE email=$1 AND operation_id=$2",
    [email, operationId]
  );
  if (!prior.rows.length) return null;
  if (fingerprint && prior.rows[0].fingerprint !== fingerprint) {
    throw new Error("工作流创建编号已使用");
  }
  const result = prior.rows[0].result as OperationWorkflowCreateResult;
  const imageIds = result.artworks.map((node) => node.id);
  const textIds = result.textNodes.map((node) => node.id);
  const live = await client.query(
    `SELECT (SELECT count(*) FROM app_artworks WHERE email=$1 AND id=ANY($2::text[]) AND deleted_at IS NULL)
      +(SELECT count(*) FROM app_canvas_text_nodes WHERE email=$1 AND id=ANY($3::text[])) AS count`,
    [email, imageIds, textIds]
  );
  if (Number(live.rows[0].count) !== imageIds.length + textIds.length) {
    throw new Error("该工作流已删除，请重新创建");
  }
  const artworkRows = await client.query(
    "SELECT * FROM app_artworks WHERE email=$1 AND id=ANY($2::text[])",
    [email, imageIds]
  );
  const textRows = await client.query(
    "SELECT * FROM app_canvas_text_nodes WHERE email=$1 AND id=ANY($2::text[])",
    [email, textIds]
  );
  const artById = new Map(artworkRows.rows.map((row) => [row.id, row]));
  const textById = new Map(textRows.rows.map((row) => [row.id, row]));
  result.artworks = result.artworks.map((node) => {
    const row = artById.get(node.id);
    if (!row) return node;
    return {
      ...node,
      image: row.image_url,
      source: row.source_url,
      title: row.title,
      prompt: row.prompt,
      width: row.image_width,
      height: row.image_height,
      canvasWidth: row.canvas_width,
      canvasHeight: row.canvas_height,
      canvasX: row.canvas_x,
      canvasY: row.canvas_y,
      parentId: row.parent_id,
      parentIds: row.parent_ids,
      groupId: row.group_id,
      canvasGroupId: row.canvas_group_id,
    };
  });
  result.textNodes = result.textNodes.map((node) => {
    const row = textById.get(node.id);
    if (!row) return node;
    return {
      ...node,
      title: row.title,
      prompt: row.prompt,
      content: row.content,
      status: row.status,
      canvasX: row.canvas_x,
      canvasY: row.canvas_y,
      width: row.canvas_width,
      height: row.canvas_height,
      sourceIds: row.source_ids,
      targetIds: row.target_ids,
      productIds: row.product_ids,
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  });
  const currentSettings = await client.query(
    "SELECT node_id, settings FROM app_canvas_node_settings WHERE email=$1 AND node_id=ANY($2::text[])",
    [email, [...imageIds, ...textIds]]
  );
  for (const row of currentSettings.rows) {
    result.settings[row.node_id] = row.settings;
  }
  await bindActualCreationProject(email, result.projectKey, { tx: client, receipt: true });
  return result;
}

export async function readOperationWorkflowReceipt(
  emailRaw: string,
  operationId: string
): Promise<OperationWorkflowCreateResult | null> {
  z.string().uuid().parse(operationId);
  await ensureSchema();
  await ensureWorkflowImportSchema();
  await ensureCreationSchema();
  const email = emailRaw.toLowerCase();
  return withTransaction(getPool(), async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [email]);
    return presetReceiptTx(client, email, operationId);
  });
}

/**
 * Atomically instantiates a curated operation workflow preset as a real,
 * persisted canvas project. Reuses existing artwork, text-node, settings and
 * workflow-import tables with full operationId idempotency and workspace scoping.
 */
export async function createOperationWorkflow(
  emailRaw: string,
  rawInput: z.infer<typeof operationWorkflowCreateRequest>
): Promise<OperationWorkflowCreateResult> {
  const input = operationWorkflowCreateRequest.parse(rawInput);
  const preset = operationWorkflowById(input.presetId);
  if (!preset) throw new Error("预设工作流不存在");

  await ensureSchema();
  await ensureWorkflowImportSchema();
  await ensureCreationSchema();

  const email = emailRaw.toLowerCase();
  const fingerprint = createHash("sha256")
    .update(`naumi-preset:${preset.id}`)
    .digest("hex");

  const prior = await withTransaction(getPool(), async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [email]);
    return presetReceiptTx(client, email, input.operationId, fingerprint);
  });
  if (prior) return prior;

  const uploaded: string[] = [];
  let keepUploads = false;
  try {
    const idByKey = new Map<string, string>();
    for (const slot of preset.inputs) {
      idByKey.set(
        slot.key,
        `${slot.kind === "text" ? "text" : "art"}-preset-${randomUUID()}`
      );
    }
    for (const step of preset.steps) {
      idByKey.set(step.key, `text-preset-${randomUUID()}`);
    }

    const firstImageInput = preset.inputs.find((slot) => slot.kind === "image");
    if (!firstImageInput) throw new Error("预设工作流缺少初始图片节点");
    const root = idByKey.get(firstImageInput.key)!;
    const projectKey = `tree:${root}`;
    const groupId = `preset-group-${randomUUID()}`;
    const now = new Date().toISOString();

    const placeholder = await createPlaceholderPng();
    const imageUrlByKey = new Map<string, string>();
    for (const slot of preset.inputs) {
      if (slot.kind !== "image") continue;
      const nodeId = idByKey.get(slot.key)!;
      const url = await uploadImage(
        placeholder.bytes,
        "image/png",
        `canvas-preset-workflows/${input.operationId}/${nodeId}.png`,
        undefined,
        email
      );
      uploaded.push(url);
      imageUrlByKey.set(slot.key, url);
    }

    const artworks: ArtworkRecord[] = [];
    const textNodes: CanvasTextNodeRecord[] = [];
    const settings: Record<string, CanvasNodeSettings> = {};
    const origins: OperationWorkflowCreateResult["manifest"]["origins"] = [];
    const memberIds: string[] = [];

    let order = 0;
    for (const slot of preset.inputs) {
      const id = idByKey.get(slot.key)!;
      memberIds.push(id);
      if (slot.kind === "image") {
        artworks.push({
          id,
          title: slot.title,
          category: "main",
          prompt: "",
          status: "completed",
          image: imageUrlByKey.get(slot.key)!,
          gradient: "from-slate-100 to-slate-50",
          parentId: null,
          parentIds: [],
          groupId: root,
          canvasGroupId: null,
          source: "workflow-placeholder",
          origin: "canvas",
          canvasX: slot.x,
          canvasY: slot.y,
          width: placeholder.width,
          height: placeholder.height,
          canvasWidth: slot.width,
          canvasHeight: slot.height,
          createdAt: now,
          creationProvenance: {
            version: 1,
            operation: "preset-workflow",
            entry: "canvas",
            ref: input.operationId,
            evidence: "server-route",
          },
        });
        settings[id] = { ...defaultNodeSettings(), order: order++ };
        origins.push({
          id,
          sourceId: slot.key,
          modelLabel: "",
          parameters: {
            presetId: preset.id,
            role: "input",
            uploadLabel: slot.uploadLabel || "上传商品图",
          },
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
        settings[id] = { ...defaultNodeSettings(), order: order++ };
        origins.push({
          id,
          sourceId: slot.key,
          modelLabel: "",
          parameters: {
            presetId: preset.id,
            role: "brief",
          },
          groups: [groupId],
          rotation: 0,
          flipX: false,
          opacity: 1,
          sourceWidth: slot.width,
          sourceHeight: slot.height,
        });
      }
    }

    for (let stepIndex = 0; stepIndex < preset.steps.length; stepIndex++) {
      const step = preset.steps[stepIndex];
      const id = idByKey.get(step.key)!;
      memberIds.push(id);
      const sourceIds = step.sourceKeys
        .map((key) => idByKey.get(key))
        .filter((value): value is string => Boolean(value));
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
        sourceIds,
        targetIds: [],
        productIds: [],
      });
      settings[id] = { ...defaultNodeSettings(), order: order++ };
      origins.push({
        id,
        sourceId: step.key,
        modelLabel: "",
        parameters: {
          presetId: preset.id,
          role: "step",
          ratio: step.ratio,
          stepIndex,
        },
        groups: [groupId],
        rotation: 0,
        flipX: false,
        opacity: 1,
        sourceWidth: step.width,
        sourceHeight: step.height,
      });
    }

    const result: OperationWorkflowCreateResult = {
      operationId: input.operationId,
      presetId: preset.id,
      projectKey,
      projectName: preset.title,
      artworks,
      textNodes,
      settings,
      missingReferences: 0,
      manifest: {
        operationId: input.operationId,
        projectKey,
        source: "naumi-preset",
        presetId: preset.id,
        version: "1.0.0",
        groups: [{ id: groupId, title: preset.title, members: memberIds }],
        decorations: [],
        origins,
      },
    };

    return await withTransaction(getPool(), async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [email]);
      const winner = await presetReceiptTx(client, email, input.operationId, fingerprint);
      if (winner) return winner;

      for (const node of result.artworks) {
        await client.query(
          `INSERT INTO app_artworks(id,email,title,category,prompt,status,image_url,gradient,created_at,parent_id,parent_ids,
            group_id,canvas_group_id,source_url,origin,canvas_x,canvas_y,image_width,image_height,canvas_width,canvas_height,creation_provenance)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb)`,
          [
            node.id,
            email,
            node.title,
            node.category,
            node.prompt,
            node.status,
            node.image,
            node.gradient,
            now,
            node.parentId,
            JSON.stringify(node.parentIds),
            root,
            node.canvasGroupId,
            node.source,
            node.origin,
            node.canvasX,
            node.canvasY,
            node.width,
            node.height,
            node.canvasWidth,
            node.canvasHeight,
            JSON.stringify(node.creationProvenance),
          ]
        );
      }

      for (const node of result.textNodes) {
        await client.query(
          `INSERT INTO app_canvas_text_nodes(id,email,project_key,title,prompt,content,status,canvas_x,canvas_y,canvas_width,canvas_height,created_at,updated_at,source_ids,target_ids,product_ids)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$13::jsonb,$14::jsonb,'[]'::jsonb)`,
          [
            node.id,
            email,
            projectKey,
            node.title,
            node.prompt,
            node.content,
            node.status,
            node.canvasX,
            node.canvasY,
            node.width,
            node.height,
            now,
            JSON.stringify(node.sourceIds),
            JSON.stringify(node.targetIds),
          ]
        );
      }

      for (const [nodeId, nodeSettings] of Object.entries(result.settings)) {
        await client.query(
          "INSERT INTO app_canvas_node_settings(email,node_id,kind,settings) VALUES($1,$2,$3,$4::jsonb)",
          [email, nodeId, nodeId.startsWith("text-") ? "text" : "image", JSON.stringify(nodeSettings)]
        );
      }

      await client.query(
        `INSERT INTO app_project_names(email,key,name,updated_at)
         VALUES($1,$2,$3,now())
         ON CONFLICT(email,key) DO UPDATE SET name=EXCLUDED.name, updated_at=now()`,
        [email, projectKey, result.projectName]
      );

      await client.query(
        "INSERT INTO app_canvas_workflow_imports(email,operation_id,fingerprint,project_key,result) VALUES($1,$2,$3,$4,$5::jsonb)",
        [email, input.operationId, fingerprint, projectKey, JSON.stringify(result)]
      );

      await bindActualCreationProject(email, projectKey, { tx: client, newRoot: true });
      keepUploads = true;
      return result;
    });
  } catch (error) {
    if (keepUploads) {
      console.warn("STORAGE_CLEANUP_PENDING operation=preset-workflow commit=unknown");
    }
    throw error;
  } finally {
    if (!keepUploads) {
      const removed = await Promise.allSettled(uploaded.map(deleteImageByUrl));
      if (removed.some((item) => item.status === "rejected")) {
        console.warn("STORAGE_CLEANUP_PENDING operation=preset-workflow");
      }
    }
  }
}
