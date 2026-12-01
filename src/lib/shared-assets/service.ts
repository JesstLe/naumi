import "server-only";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  withAssetScope,
  collectionTx,
  readsCollection,
  managesCollection,
  type AssetScope,
  type CollectionRow,
} from "./access";
import {
  collectionSchema,
  collectionChangeSchema,
  publishSchema,
  adoptSchema,
  assetChangeSchema,
  SharedAssetError,
  type SharedAsset,
  type SharedCollection,
  type AdoptionReceipt,
} from "./contracts";
import {
  prepareImage,
  stageImage,
  readAssetBytes,
  digest,
  storageDriver,
  MAX_ASSET_BYTES,
  type AssetMedia,
} from "./media";
import {
  readManagedObject,
  writeStoredObject,
  storageKeyFromManagedUrl,
} from "../storage";
import { registerPrivateMediaTx } from "../media-assets/writer";
import {
  insertAssetCopiesTx,
  readOwnedSharedAssetSourceTx,
} from "../canvas/shared-asset-writer";
import { groupLabels, GROUPS } from "../enterprise/identity/contracts";
import { sweepSharedAssetStages } from "./staging";
import { getPool } from "@/platform/db/pool";
type Row = Record<string, any>;
const failure = (code: string, message: string, status = 409): never => {
  throw new SharedAssetError(code, message, status);
};
const fingerprint = (value: unknown) => digest(JSON.stringify(value));
const assetUrl = (
  enterprise: string,
  id: string,
  version: string,
  variant: string,
) =>
  `/api/shared-assets/${id}/media?${new URLSearchParams({ enterpriseId: enterprise, versionId: version, variant })}`;
async function event(
  tx: PoolClient,
  s: AssetScope,
  kind: string,
  target: string,
  op: string,
) {
  await tx.query(
    "INSERT INTO app_shared_asset_events(enterprise_id,actor,kind,target_id,operation_id) VALUES($1,$2,$3,$4,$5)",
    [s.enterpriseId, s.actorId, kind, target, op],
  );
}
async function operation(
  tx: PoolClient,
  s: AssetScope,
  op: string,
  kind: string,
  input: unknown,
  keys: string[] = [],
  initial: unknown = null,
) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    `shared-asset:${s.enterpriseId}:${s.actorId}:${op}`,
  ]);
  const hash = fingerprint(input),
    old = (
      await tx.query(
        "SELECT * FROM app_shared_asset_operations WHERE enterprise_id=$1 AND actor=$2 AND operation_id=$3 FOR UPDATE",
        [s.enterpriseId, s.actorId, op],
      )
    ).rows[0];
  if (old) {
    if (
      old.state !== "committed" &&
      (old.state !== "staging" ||
        new Date(old.expires_at).getTime() <= Date.now())
    )
      failure(
        "ASSET_STAGE_EXPIRED",
        "这次素材操作已过期，请重新选择后提交",
        410,
      );
    if (old.fingerprint !== hash || old.kind !== kind)
      failure("ASSET_OPERATION_CONFLICT", "同一操作已用于其他内容");
    return old;
  }
  return (
    await tx.query(
      "INSERT INTO app_shared_asset_operations(enterprise_id,actor,operation_id,fingerprint,kind,object_keys,result) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) RETURNING *",
      [
        s.enterpriseId,
        s.actorId,
        op,
        hash,
        kind,
        JSON.stringify(keys),
        JSON.stringify(initial),
      ],
    )
  ).rows[0];
}
async function commitOperation(
  tx: PoolClient,
  s: AssetScope,
  op: string,
  result: unknown,
) {
  await tx.query(
    "UPDATE app_shared_asset_operations SET state='committed',result=$4::jsonb WHERE enterprise_id=$1 AND actor=$2 AND operation_id=$3",
    [s.enterpriseId, s.actorId, op, JSON.stringify(result)],
  );
  return result;
}
async function assetTx(
  tx: PoolClient,
  s: AssetScope,
  id: string,
  archived = false,
) {
  const row = (
    await tx.query(
      "SELECT * FROM app_shared_assets WHERE enterprise_id=$1 AND id=$2 FOR SHARE",
      [s.enterpriseId, id],
    )
  ).rows[0];
  if (!row) failure("ASSET_NOT_FOUND", "素材不存在或无权访问", 404);
  const collection = await collectionTx(tx, s, row.collection_id);
  if (!archived && row.status !== "active")
    failure("ASSET_ARCHIVED", "素材已撤下", 410);
  return { row, collection };
}
function wire(row: Row, s: AssetScope, c: CollectionRow): SharedAsset {
  const media = row.media as AssetMedia | null;
  return {
    id: row.id,
    collectionId: row.collection_id,
    title: row.title,
    tags: row.tags,
    status: row.status,
    version: row.version,
    versionId: row.vid,
    revision: row.revision,
    kind: media ? "image" : "recipe",
    width: media?.width || null,
    height: media?.height || null,
    bytes: media?.bytes || 0,
    creator: row.creator,
    createdAt: new Date(row.created_at).toISOString(),
    favorite: !!row.favorite,
    canManage: row.creator === s.actorId || managesCollection(s, c),
    recipe: row.recipe,
    previewUrl:
      media && row.status === "active"
        ? assetUrl(s.enterpriseId, row.id, row.vid, "preview")
        : null,
    downloadUrl:
      media && row.status === "active"
        ? assetUrl(s.enterpriseId, row.id, row.vid, "original")
        : null,
  };
}
export async function library(
  email: string,
  enterprise: string,
  query: URLSearchParams,
) {
  return withAssetScope(email, enterprise, async (tx, s) => {
    const collections = (
      await tx.query(
        "SELECT * FROM app_shared_collections WHERE enterprise_id=$1 ORDER BY created_at,id",
        [s.enterpriseId],
      )
    ).rows.filter((row) => readsCollection(s, row));
    if (query.get("collection"))
      z.string().uuid().parse(query.get("collection"));
    const type = z
      .enum(["all", "image", "recipe"])
      .parse(query.get("type") || "all");
    const page = Math.max(
        1,
        Math.min(100000, Math.floor(Number(query.get("page"))) || 1),
      ),
      q = (query.get("q") || "").slice(0, 100),
      collection = query.get("collection") || null,
      filter = query.get("filter") || "all",
      status = query.get("status") === "archived" ? "archived" : "active";
    const params = [
      s.enterpriseId,
      collections.map((c) => c.id),
      s.actorId,
      q,
      collection,
      status,
      filter,
      type,
    ];
    const where = `a.enterprise_id=$1 AND a.collection_id=ANY($2::uuid[]) AND ($4='' OR a.title ILIKE '%'||$4||'%' OR a.tags::text ILIKE '%'||$4||'%' OR c.name ILIKE '%'||$4||'%') AND ($5::uuid IS NULL OR a.collection_id=$5) AND a.status=$6 AND ($7<>'favorites' OR u.favorite) AND ($7<>'recent' OR u.last_used_at IS NOT NULL) AND ($8='all' OR $8='image' AND jsonb_typeof(v.media)='object' OR $8='recipe' AND COALESCE(jsonb_typeof(v.media),'null')='null')`;
    const rows = (
      await tx.query(
        `SELECT a.*,v.id vid,v.revision,v.media,v.recipe,COALESCE(u.favorite,false) favorite,count(*) OVER() total FROM app_shared_assets a JOIN app_shared_collections c ON c.id=a.collection_id JOIN app_shared_asset_versions v ON v.id=a.current_version LEFT JOIN app_shared_asset_usage u ON u.enterprise_id=a.enterprise_id AND u.actor=$3 AND u.asset_id=a.id WHERE ${where} ORDER BY CASE WHEN $7='recent' THEN u.last_used_at END DESC NULLS LAST,a.updated_at DESC,a.id LIMIT 24 OFFSET $9`,
        [...params, (page - 1) * 24],
      )
    ).rows;
    const total = rows[0]
      ? Number(rows[0].total)
      : Number(
          (
            await tx.query(
              `SELECT count(*) n FROM app_shared_assets a JOIN app_shared_collections c ON c.id=a.collection_id JOIN app_shared_asset_versions v ON v.id=a.current_version LEFT JOIN app_shared_asset_usage u ON u.enterprise_id=a.enterprise_id AND u.actor=$3 AND u.asset_id=a.id WHERE ${where}`,
              params,
            )
          ).rows[0].n,
        );
    return {
      collections: collections.map(
        (c) =>
          ({
            id: c.id,
            name: c.name,
            groups: c.groups,
            managers: c.managers,
            version: c.version,
            canManage: managesCollection(s, c),
          }) as SharedCollection,
      ),
      items: rows.map((row) =>
        wire(
          row,
          s,
          collections.find((c) => c.id === row.collection_id),
        ),
      ),
      total,
      page,
      groups: GROUPS.map((id) => ({ id, name: groupLabels[id] })),
      owner: s.actorId === s.ownerId,
    };
  });
}
export async function saveCollection(
  email: string,
  enterprise: string,
  raw: unknown,
  id?: string,
) {
  const input = (id ? collectionChangeSchema : collectionSchema).parse(raw);
  return withAssetScope(
    email,
    enterprise,
    async (tx, s) => {
      const old = id ? await collectionTx(tx, s, id, true) : null;
      if (
        input.groups.length &&
        s.actorId !== s.ownerId &&
        (!s.group ||
          !(input.groups as string[]).includes(s.group) ||
          input.groups.some((g) => g !== s.group))
      )
        failure("ASSET_GROUP_SCOPE", "仅企业负责人可创建跨组素材集", 403);
      const people = (
        await tx.query(
          "SELECT account_email FROM app_identity_subjects WHERE account_email=ANY($1::text[])",
          [input.managers],
        )
      ).rows.map((r) => r.account_email);
      if (
        input.managers.some(
          (person) => !s.memberIds.has(person) || !people.includes(person),
        )
      )
        failure("ASSET_MANAGER", "维护者须为当前企业有效成员", 400);
      const op = await operation(tx, s, input.operationId, "collection", {
        input,
        id,
      });
      if (op.state === "committed") return op.result;
      const key = id || randomUUID();
      let saved;
      if (old) {
        saved = (
          await tx.query(
            "UPDATE app_shared_collections SET name=$3,groups=$4::jsonb,managers=$5::jsonb,version=version+1 WHERE enterprise_id=$1 AND id=$2 AND version=$6 RETURNING *",
            [
              s.enterpriseId,
              key,
              input.name,
              JSON.stringify(input.groups),
              JSON.stringify(input.managers),
              (input as unknown as { expectedVersion: number }).expectedVersion,
            ],
          )
        ).rows[0];
        if (!saved)
          failure("ASSET_VERSION_CONFLICT", "素材集已更新，请刷新后再修改");
      } else
        saved = (
          await tx.query(
            "INSERT INTO app_shared_collections(id,enterprise_id,name,groups,managers,creator) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6) RETURNING *",
            [
              key,
              s.enterpriseId,
              input.name,
              JSON.stringify(input.groups),
              JSON.stringify(input.managers),
              s.actorId,
            ],
          )
        ).rows[0];
      await event(tx, s, "collection", key, input.operationId);
      return commitOperation(tx, s, input.operationId, {
        id: key,
        name: saved.name,
        groups: saved.groups,
        managers: saved.managers,
        version: saved.version,
        canManage: true,
      });
    },
    true,
  );
}
export async function getAsset(
  email: string,
  enterprise: string,
  id: string,
  versionId?: string,
) {
  return withAssetScope(email, enterprise, async (tx, s) => {
    const { row, collection } = await assetTx(tx, s, id, true);
    const versions = (
      await tx.query(
        "SELECT id,revision,created_at,media,recipe FROM app_shared_asset_versions WHERE asset_id=$1 ORDER BY revision DESC",
        [id],
      )
    ).rows;
    const current = versions.find(
      (v) => v.id === (versionId || row.current_version),
    );
    if (!current) failure("ASSET_NOT_FOUND", "素材版本不存在", 404);
    return {
      ...wire(
        { ...row, ...current, id: row.id, vid: current.id },
        s,
        collection,
      ),
      versions: versions.map((v) => ({
        id: v.id,
        revision: v.revision,
        createdAt: new Date(v.created_at).toISOString(),
      })),
    };
  });
}
export async function publishAsset(
  email: string,
  enterprise: string,
  raw: unknown,
  file?: Uint8Array,
) {
  const input = publishSchema.parse(raw);
  let source: Row | undefined;
  const existing = await withAssetScope(email, enterprise, async (tx, s) => {
    await collectionTx(tx, s, input.collectionId);
    return (
      await tx.query(
        "SELECT kind,state,result FROM app_shared_asset_operations WHERE enterprise_id=$1 AND actor=$2 AND operation_id=$3",
        [s.enterpriseId, s.actorId, input.operationId],
      )
    ).rows[0];
  });
  if (existing?.state === "committed") {
    if (
      existing.kind !== "publish" ||
      existing.result.inputDigest !== fingerprint(input) ||
      existing.result.fileHash !== (file ? digest(file) : null)
    )
      failure("ASSET_OPERATION_CONFLICT", "同一操作已用于其他内容");
    return {
      assetId: existing.result.assetId,
      versionId: existing.result.versionId,
    };
  }

  const before = await withAssetScope(email, enterprise, async (tx, s) => {
    await collectionTx(tx, s, input.collectionId);
    if (input.assetId) {
      const { row, collection } = await assetTx(tx, s, input.assetId, true);
      if (
        row.collection_id !== input.collectionId ||
        (row.creator !== s.actorId && !managesCollection(s, collection))
      )
        failure("ASSET_MANAGEMENT_REQUIRED", "没有此素材的维护权限", 403);
      if (row.version !== input.expectedVersion)
        failure("ASSET_VERSION_CONFLICT", "素材已更新，请刷新");
    }
    if (input.sourceId)
      source = await readOwnedSharedAssetSourceTx(
        tx,
        s.actorId,
        s.enterpriseId,
        input.sourceId,
      );
    return { subjectId: s.subjectId };
  });
  const bytes =
      file ||
      (source
        ? (await readManagedObject(source.image_url, MAX_ASSET_BYTES)).bytes
        : undefined),
    prepared = bytes ? await prepareImage(bytes) : null;
  const recipe = input.includeRecipe
    ? input.recipe ||
      (source?.prompt
        ? {
            prompt: String(source.prompt),
            ...(source.ratio ? { ratio: source.ratio } : {}),
            ...(source.resolution ? { resolution: source.resolution } : {}),
          }
        : undefined)
    : undefined;
  if (!prepared && !recipe) failure("ASSET_EMPTY", "请选择图片或填写配方", 400);
  const normalized = {
    input,
    hash: prepared?.hash || null,
    recipe: recipe || null,
    source: source
      ? {
          id: source.id,
          url: source.image_url,
          revision: source.canvas_image_revision,
          prompt: input.includeRecipe ? source.prompt : undefined,
        }
      : null,
  };
  const reserved = await withAssetScope(email, enterprise, async (tx, s) => {
    await collectionTx(tx, s, input.collectionId);
    const versionId = randomUUID(),
      assetId = input.assetId || randomUUID(),
      prefix = `enterprise-assets/${s.enterpriseId}/${versionId}`;
    return operation(
      tx,
      s,
      input.operationId,
      "publish",
      normalized,
      prepared
        ? [
            `${prefix}/original.${prepared.mime === "image/jpeg" ? "jpg" : prepared.mime.slice(6)}`,
            `${prefix}/preview.png`,
          ]
        : [],
      { assetId, versionId, prefix },
    );
  });
  if (reserved.state === "committed")
    return {
      assetId: reserved.result.assetId,
      versionId: reserved.result.versionId,
    };
  await sweepSharedAssetStages().catch(() =>
    console.warn("SHARED_ASSET_CLEANUP_PENDING"),
  );
  const planned = reserved.result,
    media = prepared ? await stageImage(prepared, planned.prefix) : null;
  return withAssetScope(email, enterprise, async (tx, s) => {
    const c = await collectionTx(tx, s, input.collectionId),
      op = await operation(tx, s, input.operationId, "publish", normalized);
    if (op.state === "committed")
      return { assetId: op.result.assetId, versionId: op.result.versionId };
    if (source) {
      const now = await readOwnedSharedAssetSourceTx(
        tx,
        s.actorId,
        s.enterpriseId,
        source.id,
      );
      if (
        now.canvas_image_revision !== source.canvas_image_revision ||
        now.image_url !== source.image_url ||
        (input.includeRecipe && now.prompt !== source.prompt)
      )
        failure("ASSET_SOURCE_CHANGED", "源作品已变化，请重新入库");
    }
    let revision = 1;
    if (input.assetId) {
      const { row, collection } = await assetTx(tx, s, input.assetId, true);
      if (row.creator !== s.actorId && !managesCollection(s, collection))
        failure("ASSET_MANAGEMENT_REQUIRED", "没有此素材的维护权限", 403);
      if (row.version !== input.expectedVersion)
        failure("ASSET_VERSION_CONFLICT", "素材已更新，请刷新");
      revision = Number(
        (
          await tx.query(
            "SELECT COALESCE(max(revision),0)+1 next FROM app_shared_asset_versions WHERE asset_id=$1",
            [input.assetId],
          )
        ).rows[0].next,
      );
    } else
      await tx.query(
        "INSERT INTO app_shared_assets(id,enterprise_id,collection_id,title,tags,creator,creator_subject) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7)",
        [
          planned.assetId,
          s.enterpriseId,
          input.collectionId,
          input.title,
          JSON.stringify(input.tags),
          s.actorId,
          before.subjectId,
        ],
      );
    await tx.query(
      "INSERT INTO app_shared_asset_versions(id,asset_id,revision,media,recipe,source,creator) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7)",
      [
        planned.versionId,
        planned.assetId,
        revision,
        JSON.stringify(media),
        JSON.stringify(recipe || null),
        JSON.stringify(
          source
            ? { kind: "artwork", id: source.id }
            : { kind: prepared ? "upload" : "recipe" },
        ),
        s.actorId,
      ],
    );
    const updated = await tx.query(
      "UPDATE app_shared_assets SET current_version=$3,title=$4,tags=$5::jsonb,version=version+1,updated_at=now() WHERE enterprise_id=$1 AND id=$2 AND version=$6 RETURNING *",
      [
        s.enterpriseId,
        planned.assetId,
        planned.versionId,
        input.title,
        JSON.stringify(input.tags),
        input.assetId ? input.expectedVersion : 1,
      ],
    );
    if (!updated.rowCount)
      failure("ASSET_VERSION_CONFLICT", "素材已更新，请刷新");
    const result = wire(
      {
        ...updated.rows[0],
        vid: planned.versionId,
        revision,
        media,
        recipe: recipe || null,
      },
      s,
      c,
    );
    await event(tx, s, "publish", planned.assetId, input.operationId);
    await commitOperation(tx, s, input.operationId, {
      assetId: planned.assetId,
      versionId: planned.versionId,
      inputDigest: fingerprint(input),
      fileHash: file ? digest(file) : null,
    });
    return { assetId: planned.assetId, versionId: planned.versionId };
  });
}
export async function changeAsset(
  email: string,
  enterprise: string,
  id: string,
  raw: unknown,
) {
  const input = assetChangeSchema.parse(raw);
  return withAssetScope(email, enterprise, async (tx, s) => {
    const { row, collection } = await assetTx(tx, s, id, true);
    if (row.creator !== s.actorId && !managesCollection(s, collection))
      failure("ASSET_MANAGEMENT_REQUIRED", "没有此素材的维护权限", 403);
    const op = await operation(tx, s, input.operationId, "asset-change", {
      id,
      input,
    });
    if (op.state === "committed") return op.result;
    const result = (
      await tx.query(
        "UPDATE app_shared_assets SET status=$3,title=$4,tags=$5::jsonb,version=version+1,updated_at=now() WHERE enterprise_id=$1 AND id=$2 AND version=$6 RETURNING id",
        [
          s.enterpriseId,
          id,
          input.action === "archive"
            ? "archived"
            : input.action === "restore"
              ? "active"
              : row.status,
          input.title || row.title,
          JSON.stringify(input.tags || row.tags),
          input.expectedVersion,
        ],
      )
    ).rows[0];
    if (!result) failure("ASSET_VERSION_CONFLICT", "素材已更新，请刷新");
    await event(tx, s, input.action, id, input.operationId);
    return commitOperation(tx, s, input.operationId, { id });
  });
}
export async function favoriteAsset(
  email: string,
  enterprise: string,
  id: string,
  enabled: boolean,
) {
  return withAssetScope(email, enterprise, async (tx, s) => {
    await assetTx(tx, s, id);
    await tx.query(
      "INSERT INTO app_shared_asset_usage(enterprise_id,actor,asset_id,favorite) VALUES($1,$2,$3,$4) ON CONFLICT(enterprise_id,actor,asset_id) DO UPDATE SET favorite=EXCLUDED.favorite",
      [s.enterpriseId, s.actorId, id, enabled],
    );
    return { id, favorite: enabled };
  });
}
export async function assetMedia(
  email: string,
  enterprise: string,
  id: string,
  version: string,
  preview = true,
) {
  const frozen = await withAssetScope(email, enterprise, async (tx, s) => {
    await assetTx(tx, s, id);
    return (
      await tx.query(
        "SELECT media FROM app_shared_asset_versions WHERE asset_id=$1 AND id=$2",
        [id, version],
      )
    ).rows[0]?.media as AssetMedia | null;
  });
  if (!frozen) failure("ASSET_NOT_FOUND", "素材文件不存在", 404);
  const bytes = await readAssetBytes(frozen!, preview);
  await withAssetScope(email, enterprise, async (tx, s) => {
    await assetTx(tx, s, id);
  });
  return { bytes, mime: preview ? "image/png" : frozen!.mime };
}
export async function adoptAssets(
  email: string,
  enterprise: string,
  raw: unknown,
): Promise<AdoptionReceipt> {
  const input = adoptSchema.parse(raw),
    frozen = await withAssetScope(email, enterprise, async (tx, s) => {
      const old = (
        await tx.query(
          "SELECT * FROM app_shared_asset_operations WHERE enterprise_id=$1 AND actor=$2 AND operation_id=$3",
          [s.enterpriseId, s.actorId, input.operationId],
        )
      ).rows[0];
      if (old?.state === "committed") {
        if (old.kind !== "adopt" || old.fingerprint !== fingerprint(input))
          failure("ASSET_OPERATION_CONFLICT", "同一操作已用于其他内容");
        return { items: [], op: old };
      }
      const items = [];
      for (const id of input.versions) {
        const v = (
          await tx.query(
            "SELECT * FROM app_shared_asset_versions WHERE id=$1",
            [id],
          )
        ).rows[0];
        if (!v) failure("ASSET_NOT_FOUND", "素材版本不存在", 404);
        const { row } = await assetTx(tx, s, v.asset_id);
        items.push({
          assetId: row.id,
          versionId: v.id,
          title: row.title,
          media: v.media as AssetMedia | null,
          recipe: v.recipe,
        });
      }
      if (input.update) {
        const proof = (
          await tx.query(
            "SELECT 1 FROM app_shared_asset_adoptions WHERE enterprise_id=$1 AND actor=$2 AND node_id=$3 AND project_key=$4 AND asset_id=$5 LIMIT 1",
            [
              s.enterpriseId,
              s.actorId,
              input.update.nodeId,
              input.projectKey,
              items[0].assetId,
            ],
          )
        ).rowCount;
        if (!proof)
          failure("ASSET_UPDATE_SOURCE", "该节点不是此素材的取用副本", 403);
      }
      const op = await operation(tx, s, input.operationId, "adopt", input, [], {
        prefix: `shared-asset-copies/${s.enterpriseId}/${digest(s.actorId)}/${input.operationId}`,
      });
      return { items, op };
    });
  if (frozen.op.state === "committed") return frozen.op.result;
  await sweepSharedAssetStages().catch(() =>
    console.warn("SHARED_ASSET_CLEANUP_PENDING"),
  );
  const media: (AssetMedia | null)[] = [];
  for (const [index, item] of frozen.items.entries()) {
    if (!item.media) {
      media.push(null);
      continue;
    }
    const key = `${frozen.op.result.prefix}/${index}.${item.media.mime === "image/jpeg" ? "jpg" : item.media.mime.slice(6)}`,
      bytes = await readAssetBytes(item.media);
    await withAssetScope(email, enterprise, async (tx, s) => {
      await operation(tx, s, input.operationId, "adopt", input);
      await tx.query(
        "UPDATE app_shared_asset_operations SET object_keys=$4::jsonb WHERE enterprise_id=$1 AND actor=$2 AND operation_id=$3",
        [
          s.enterpriseId,
          s.actorId,
          input.operationId,
          JSON.stringify(
            frozen.items
              .map((v, i) =>
                v.media
                  ? `${frozen.op.result.prefix}/${i}.${v.media.mime === "image/jpeg" ? "jpg" : v.media.mime.slice(6)}`
                  : null,
              )
              .filter(Boolean),
          ),
        ],
      );
    });
    const saved = await writeStoredObject(bytes, item.media.mime, key);
    media.push({ ...item.media, key, remoteReady: saved.remoteReady });
  }
  return withAssetScope(email, enterprise, async (tx, s) => {
    const op = await operation(tx, s, input.operationId, "adopt", input);
    if (op.state === "committed") return op.result;
    for (const item of frozen.items) await assetTx(tx, s, item.assetId);
    for (const m of media)
      if (m)
        await registerPrivateMediaTx(tx, {
          key: m.key,
          owner: s.actorId,
          driver: storageDriver,
          remoteReady: m.remoteReady,
          contentType: m.mime,
          sha256: m.sha256,
          bytes: m.bytes,
        });
    const result = await insertAssetCopiesTx(tx, {
      actor: s.actorId,
      enterprise: s.enterpriseId,
      operation: input.operationId,
      project: input.projectKey,
      update: input.update,
      x: input.x,
      y: input.y,
      items: frozen.items.map((v, i) => ({
        ...v,
        ...(media[i]
          ? {
              image: "/media/" + media[i]!.key,
              width: media[i]!.width,
              height: media[i]!.height,
            }
          : {}),
      })),
    });
    for (const source of result.sources) {
      await tx.query(
        "INSERT INTO app_shared_asset_adoptions(enterprise_id,actor,operation_id,asset_id,version_id,project_key,node_id) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          s.enterpriseId,
          s.actorId,
          input.operationId,
          source.assetId,
          source.versionId,
          result.projectKey,
          source.nodeId,
        ],
      );
      await tx.query(
        "INSERT INTO app_shared_asset_usage(enterprise_id,actor,asset_id,last_used_at) VALUES($1,$2,$3,now()) ON CONFLICT(enterprise_id,actor,asset_id) DO UPDATE SET last_used_at=now()",
        [s.enterpriseId, s.actorId, source.assetId],
      );
      await event(tx, s, "adopt", source.assetId, input.operationId);
    }
    return commitOperation(
      tx,
      s,
      input.operationId,
      result,
    ) as Promise<AdoptionReceipt>;
  });
}

/** Only show updates for unmodified library copies in the actor's current tenant project. */
export async function assetUpdates(
  email: string,
  enterprise: string,
  project: string,
) {
  return withAssetScope(email, enterprise, async (tx, s) => {
    const rows = (
      await tx.query(
        `SELECT DISTINCT ON(d.node_id) d.node_id,d.asset_id,d.version_id,a.current_version,a.title,a.collection_id,a.status,n.image_url,n.canvas_image_version,n.canvas_image_revision
   FROM app_shared_asset_adoptions d JOIN app_shared_assets a ON a.id=d.asset_id JOIN app_artworks n ON n.id=d.node_id AND n.email=d.actor
   WHERE d.enterprise_id=$1 AND d.actor=$2 AND d.project_key=$3 AND n.deleted_at IS NULL AND n.group_id=$4
   ORDER BY d.node_id,d.created_at,d.operation_id`,
        [s.enterpriseId, s.actorId, project, project.slice(5)],
      )
    ).rows;
    const result = [];
    for (const row of rows) {
      if (row.status !== "active") continue;
      const c = (
        await tx.query(
          "SELECT * FROM app_shared_collections WHERE id=$1 AND enterprise_id=$2",
          [row.collection_id, s.enterpriseId],
        )
      ).rows[0];
      if (!c || !readsCollection(s, c)) continue;
      const current = row.canvas_image_version,
        id = current?.id?.startsWith("shared-asset:")
          ? current.id.slice(13)
          : !current || current.id === "initial"
            ? row.version_id
            : null;
      if (id && id !== row.current_version)
        result.push({
          nodeId: row.node_id,
          assetId: row.asset_id,
          versionId: id,
          latestVersionId: row.current_version,
          title: row.title,
          expectedImage: current?.image || row.image_url,
          expectedRevision: Number(row.canvas_image_revision),
        });
    }
    return result;
  });
}
