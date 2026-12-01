import "server-only";
import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import {
  insertSharedArtworkTx,
  insertSharedTextTx,
} from "./sharing-repository";
import { writeCopiedImagePromptTx } from "./image-prompt-repository";
import {
  acceptCreationTx,
  completeCreationTx,
  creationLinkTx,
} from "../saas/creation-writer";
import { adaptiveCanvasImageSize, canvasImageImportGrid } from "./image-size";
import { canvasSourceProjectKeysTx } from "./image-prompt-service";
import { readAccountCreationPolicy } from "../accounts/creation-policy-store";
import {
  CanvasAssetCopyError,
  type AssetCopyReceipt as AdoptionReceipt,
  type AssetCopyRecipe as AssetRecipe,
} from "./asset-copy-contract";
async function bindCopyMediaTx(
  tx: PoolClient,
  actor: string,
  enterprise: string,
  reference: string,
) {
  await tx.query(
    "INSERT INTO app_creation_contexts(actor_email,context_kind,context_id,scope_kind,tenant_id) VALUES($1,'media',$2,'tenant',$3) ON CONFLICT DO NOTHING",
    [actor, reference, enterprise],
  );
  const saved = (
    await tx.query(
      "SELECT scope_kind,tenant_id FROM app_creation_contexts WHERE actor_email=$1 AND context_kind='media' AND context_id=$2 FOR SHARE",
      [actor, reference],
    )
  ).rows[0];
  if (saved?.scope_kind !== "tenant" || saved.tenant_id !== enterprise)
    throw new CanvasAssetCopyError(
      "ASSET_MEDIA_SCOPE",
      "素材归属已改变，请重新取用",
    );
}
export async function insertAssetCopiesTx(
  tx: PoolClient,
  input: {
    actor: string;
    enterprise: string;
    operation: string;
    project?: string;
    update?: {
      nodeId: string;
      expectedImage: string;
      expectedRevision: number;
    };
    x: number;
    y: number;
    items: {
      assetId: string;
      versionId: string;
      title: string;
      recipe: AssetRecipe | null;
      image?: string;
      width?: number;
      height?: number;
    }[];
  },
): Promise<AdoptionReceipt> {
  if ((await readAccountCreationPolicy(input.actor, tx))?.personalOnly)
    throw new CanvasAssetCopyError(
      "PERSONAL_ONLY",
      "当前账号仅使用个人空间",
      403,
    );
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    input.actor,
  ]);
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    `video-node-graph:${input.actor}`,
  ]);
  const project = input.project || `tree:${randomUUID()}`;
  if (input.project) {
    const binding = (
      await tx.query(
        "SELECT scope_kind,tenant_id FROM app_creation_contexts WHERE actor_email=$1 AND context_kind='project' AND context_id=$2 FOR SHARE",
        [input.actor, project],
      )
    ).rows[0];
    if (
      binding?.scope_kind !== "tenant" ||
      binding.tenant_id !== input.enterprise
    )
      throw new CanvasAssetCopyError(
        "ASSET_TARGET_SCOPE",
        "请在同企业画布使用，或新建企业画布",
        409,
      );
    const physical = (
      await tx.query(
        "SELECT 1 FROM app_artworks WHERE email=$1 AND deleted_at IS NULL AND group_id=$2 UNION ALL SELECT 1 FROM app_canvas_text_nodes WHERE email=$1 AND project_key=$3 UNION ALL SELECT 1 FROM app_canvas_video_projects WHERE email=$1 AND project_key=$3 LIMIT 1",
        [input.actor, project.slice(5), project],
      )
    ).rowCount;
    if (!physical)
      throw new CanvasAssetCopyError(
        "ASSET_TARGET_MISSING",
        "目标画布不存在",
        404,
      );
  } else {
    await tx.query(
      "INSERT INTO app_canvas_video_projects(email,project_key) VALUES($1,$2)",
      [input.actor, project],
    );
    await tx.query(
      "INSERT INTO app_project_names(email,key,name) VALUES($1,$2,$3)",
      [input.actor, project, "企业素材创作"],
    );
  }
  for (const item of input.items)
    if (item.image)
      await bindCopyMediaTx(tx, input.actor, input.enterprise, item.image);
  const creation = await acceptCreationTx(
    tx,
    "canvas-copy",
    input.operation,
    input.actor,
    {},
    {
      actorEmail: input.actor,
      scopeKind: "tenant",
      tenantId: input.enterprise,
      parentContext: project,
      requestText: "从企业素材库取用",
    },
  );
  const artworkIds: string[] = [],
    textIds: string[] = [],
    sources: AdoptionReceipt["sources"] = [];
  if (input.update) {
    const target = input.update,
      item = input.items[0];
    if (input.items.length !== 1 || !item.image)
      throw new CanvasAssetCopyError(
        "ASSET_UPDATE_KIND",
        "请使用图片版本更新图片节点",
        400,
      );
    const node = (
      await tx.query(
        "SELECT * FROM app_artworks WHERE email=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE",
        [input.actor, target.nodeId],
      )
    ).rows[0];
    if (
      !node ||
      `tree:${node.group_id || node.id}` !== project ||
      node.video_url
    )
      throw new CanvasAssetCopyError(
        "ASSET_TARGET_MISSING",
        "目标图片不存在",
        404,
      );
    await bindCopyMediaTx(tx, input.actor, input.enterprise, node.id);
    const current = node.canvas_image_version || {
      id: "initial",
      image: node.image_url,
      prompt: node.prompt || "",
      width: node.image_width,
      height: node.image_height,
      ratio: node.ratio,
      resolution: node.resolution,
      style: node.style,
    };
    const locked = (
      await tx.query(
        "SELECT settings FROM app_canvas_node_settings WHERE email=$1 AND node_id=$2 FOR SHARE",
        [input.actor, node.id],
      )
    ).rows[0]?.settings?.locked;
    if (
      locked ||
      current.image !== target.expectedImage ||
      Number(node.canvas_image_revision) !== target.expectedRevision
    )
      throw new CanvasAssetCopyError(
        "ASSET_TARGET_CHANGED",
        "图片已修改或锁定，请重新选择后更新",
      );
    await tx.query(
      "INSERT INTO app_canvas_image_versions(email,node_id,version_id,asset) VALUES($1,$2,'initial',$3::jsonb) ON CONFLICT DO NOTHING",
      [
        input.actor,
        node.id,
        JSON.stringify({
          image: node.image_url,
          prompt: node.prompt || "",
          width: node.image_width,
          height: node.image_height,
          ratio: node.ratio,
          resolution: node.resolution,
          style: node.style,
        }),
      ],
    );
    const versionId = "shared-asset:" + item.versionId,
      newAsset = {
        image: item.image,
        prompt: current.prompt,
        width: item.width,
        height: item.height,
        ratio: current.ratio,
        resolution: current.resolution,
        style: current.style,
      };
    if (current.id === versionId)
      throw new CanvasAssetCopyError(
        "ASSET_TARGET_CHANGED",
        "所选图片已是此版本",
      );
    const asset =
      (
        await tx.query(
          "SELECT asset FROM app_canvas_image_versions WHERE email=$1 AND node_id=$2 AND version_id=$3",
          [input.actor, node.id, versionId],
        )
      ).rows[0]?.asset || newAsset;
    await tx.query(
      "INSERT INTO app_canvas_image_versions(email,node_id,version_id,operation_id,asset) VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(email,node_id,version_id) DO NOTHING",
      [input.actor, node.id, versionId, input.operation, JSON.stringify(asset)],
    );
    await tx.query(
      "UPDATE app_artworks SET canvas_image_version=$3::jsonb,canvas_image_revision=canvas_image_revision+1 WHERE email=$1 AND id=$2",
      [input.actor, node.id, JSON.stringify({ ...asset, id: versionId })],
    );
    const update = {
      nodeId: node.id,
      applied: true,
      previousVersionId: current.id,
      previousImage: current.image,
      versionId,
      revision: target.expectedRevision + 1,
    };
    if (!creation) throw Error("素材更新记录未形成");
    await completeCreationTx(tx, creation, input.actor, "succeeded", {
      artworkIds: [node.id],
      summary: "企业素材版本已更新",
    });
    return {
      projectKey: project,
      artworkIds: [node.id],
      textIds: [],
      sources: [
        { assetId: item.assetId, versionId: item.versionId, nodeId: node.id },
      ],
      update,
    };
  }
  const sizes = input.items.map((item) =>
    item.image
      ? adaptiveCanvasImageSize(item.width, item.height)
      : { width: 380, height: 240 },
  );
  const grid = canvasImageImportGrid(sizes, 4, {
    x: 60,
    y: 60,
    title: 36,
    minimumRow: 240,
  });
  for (const [index, item] of input.items.entries()) {
    const id = (item.image ? "" : "text-") + randomUUID(),
      x = input.x + grid.positions[index].x,
      y = input.y + grid.positions[index].y;
    if (item.image) {
      await insertSharedArtworkTx(tx, input.actor, id, project, {
        title: item.title,
        category: "main",
        status: "completed",
        prompt: item.recipe?.prompt || "",
        image_url: item.image,
        video_url: null,
        parent_id: null,
        parent_ids: [],
        canvas_group_id: null,
        canvas_x: x,
        canvas_y: y,
        canvas_width: sizes[index].width,
        canvas_height: sizes[index].height,
        image_width: item.width,
        image_height: item.height,
        source_marker: "canvas-add",
        ratio: item.recipe?.ratio || null,
        resolution: item.recipe?.resolution || null,
      });
      artworkIds.push(id);
      await bindCopyMediaTx(tx, input.actor, input.enterprise, id);
      if (item.recipe)
        await writeCopiedImagePromptTx(
          tx,
          input.actor,
          id,
          project,
          {
            version: 1,
            prompt: item.recipe.prompt,
            bindings: [],
            activeKeys: [],
            additionalKeys: [],
            hiddenReferenceIds: [],
          },
          { scopeKind: "tenant", tenantId: input.enterprise },
        );
    } else {
      await insertSharedTextTx(tx, input.actor, id, project, {
        title: item.title,
        prompt: "",
        content: item.recipe?.prompt || "",
        status: "completed",
        canvas_x: x,
        canvas_y: y,
        canvas_width: 380,
        canvas_height: 240,
        source_ids: [],
        target_ids: [],
        product_ids: [],
      });
      textIds.push(id);
      if (creation)
        await creationLinkTx(
          tx,
          creation,
          input.actor,
          "text-node",
          id,
          "output",
        );
    }
    sources.push({
      assetId: item.assetId,
      versionId: item.versionId,
      nodeId: id,
    });
  }
  if (!creation) throw new Error("素材取用记录未形成");
  await completeCreationTx(tx, creation, input.actor, "succeeded", {
    artworkIds,
    summary: "企业素材已添加到画布",
  });
  return { projectKey: project, artworkIds, textIds, sources };
}

/** Read only the explicitly selected owned source. No other Canvas contents enter the library. */
export async function readOwnedSharedAssetSourceTx(
  tx: PoolClient,
  actor: string,
  enterprise: string,
  id: string,
) {
  const row = (
    await tx.query(
      "SELECT * FROM app_artworks WHERE email=$1 AND id=$2 AND deleted_at IS NULL FOR SHARE",
      [actor, id],
    )
  ).rows[0];
  const originalUrl = row?.image_url;
  if (row?.canvas_image_version) {
    const v = row.canvas_image_version;
    row.image_url = v.image;
    row.prompt = v.prompt || "";
    row.ratio = v.ratio;
    row.resolution = v.resolution;
  }
  if (!row || !row.image_url?.startsWith("/media/"))
    throw new CanvasAssetCopyError(
      "ASSET_SOURCE",
      "请先保存可用的图片作品",
      404,
    );
  const keys = await canvasSourceProjectKeysTx(tx, actor, row);
  const contexts = (
    await tx.query(
      `SELECT scope_kind,tenant_id FROM app_creation_contexts WHERE actor_email=$1 AND ((context_kind='project' AND context_id=ANY($2::text[])) OR (context_kind='media' AND context_id=ANY($3::text[]))) FOR SHARE`,
      [actor, keys, [row.id, row.image_url, originalUrl]],
    )
  ).rows;
  const outputs = (
    await tx.query(
      "SELECT c.scope_kind,c.tenant_id,c.actor_email FROM app_creation_links l JOIN app_creation_records c ON c.id=l.creation_id WHERE l.target_type='artwork' AND l.relation='output' AND l.target_id=$1",
      [id],
    )
  ).rows;
  if (
    contexts.some(
      (binding) =>
        binding.scope_kind === "legacy_unconfirmed" ||
        (binding.scope_kind === "tenant" && binding.tenant_id !== enterprise),
    ) ||
    outputs.some(
      (binding) =>
        binding.actor_email !== actor ||
        binding.scope_kind === "legacy_unconfirmed" ||
        (binding.scope_kind === "tenant" && binding.tenant_id !== enterprise),
    )
  )
    throw new CanvasAssetCopyError(
      "ASSET_SOURCE_SCOPE",
      "不能直接分享其他企业或归属待确认的作品",
      403,
    );
  return row;
}
