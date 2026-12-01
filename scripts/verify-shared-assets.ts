import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs/promises";
import sharp from "sharp";
import { getPool } from "../src/platform/db/pool";
import { closeDatabasePools } from "../src/lib/db/connection";
import { ensureSharedAssetSchema } from "../src/lib/shared-assets/schema";
import * as service from "../src/lib/shared-assets/service";
import {
  assetMedia,
  library,
  publishAsset,
  saveCollection,
  adoptAssets,
  changeAsset,
  getAsset,
} from "../src/lib/shared-assets/service";
import { withAssetScope } from "../src/lib/shared-assets/access";
import { writeStoredObject, readManagedObject } from "../src/lib/storage";
import { canReadMedia, registerMediaAsset } from "../src/lib/media-assets";
import { sharedAssetHttp } from "../src/lib/shared-assets/http";
import { signUserSession } from "../src/lib/native-auth";
const pool = getPool(),
  enterprise = randomUUID(),
  foreign = randomUUID(),
  owner = "owner@fixture.test",
  alice = "a.b@fixture.test",
  bob = "a_b@fixture.test",
  outsider = "outsider@fixture.test";
let checks = 0,
  network = 0;
global.fetch = async () => {
  network++;
  throw Error("No outbound traffic allowed");
};
const pass = (name: string) => {
    checks++;
    console.log("PASS " + checks + " " + name);
  },
  op = () => randomUUID(),
  query = (x: Record<string, string> = {}) => new URLSearchParams(x),
  reject = async (work: () => Promise<unknown>, code?: string) =>
    assert.rejects(work, (e: any) => !code || e.code === code);
const hash = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
(async () => {
  await ensureSharedAssetSchema();
  for (const email of [owner, alice, bob, outsider]) {
    await pool.query(
      "INSERT INTO app_users(email,name,password_hash,renews_at,role) VALUES($1,$1,'fixture',now()+interval '1 year','user')",
      [email],
    );
    await pool.query(
      "INSERT INTO app_identity_subjects(subject_id,account_email) VALUES($1,$2)",
      [op(), email],
    );
  }
  await pool.query(
    "INSERT INTO app_account_teams(id,name,owner_email,authorized_until) VALUES($1,'企业素材验收',$2,now()+interval '1 year')",
    [enterprise, owner],
  );
  await pool.query("INSERT INTO app_enterprise_settings(team_id) VALUES($1)", [
    enterprise,
  ]);
  await pool.query(
    "INSERT INTO app_team_access_grants(email,scope,created_by,updated_by) VALUES($1,'owned','fixture','fixture')",
    [owner],
  );
  for (const email of [alice, bob]) {
    await pool.query(
      "INSERT INTO app_enterprise_members(enterprise_id,email,supervisor_email,employment) VALUES($1,$2,$3,'permanent')",
      [enterprise, email, owner],
    );
    await pool.query(
      "INSERT INTO app_identity_organizations(enterprise_id,subject_id,organization) SELECT $1,subject_id,$3::jsonb FROM app_identity_subjects WHERE account_email=$2",
      [
        enterprise,
        email,
        JSON.stringify({
          homeGroup: email === alice ? "operations" : "ecommerce-production",
        }),
      ],
    );
  }
  const collection: any = await saveCollection(owner, enterprise, {
    operationId: op(),
    name: "产品原图",
    groups: [],
    managers: [],
  });
  const group: any = await saveCollection(owner, enterprise, {
    operationId: op(),
    name: "运营内部",
    groups: ["operations"],
    managers: [],
  });
  assert.equal(
    (await library(alice, enterprise, query())).collections.length,
    2,
  );
  assert.equal((await library(bob, enterprise, query())).collections.length, 1);
  await reject(() => library(outsider, enterprise, query()));
  pass("Real enterprise membership and central group visibility");
  const image = await sharp({
    create: {
      width: 48,
      height: 36,
      channels: 4,
      background: { r: 240, g: 80, b: 90, alpha: 0.35 },
    },
  })
    .png()
    .toBuffer();
  const input = {
    operationId: op(),
    collectionId: collection.id,
    title: "透明产品",
    tags: ["产品"],
    includeRecipe: true,
    recipe: { prompt: "透明产品场景", ratio: "1:1" },
  };
  const published: any = await publishAsset(alice, enterprise, input, image),
    asset = await getAsset(alice, enterprise, published.assetId);
  assert.equal(asset.width, 48);
  assert.deepEqual(
    await publishAsset(alice, enterprise, input, image),
    published,
  );
  assert.equal(
    (await pool.query("SELECT count(*) n FROM app_shared_assets")).rows[0].n,
    "1",
  );
  await reject(
    () => publishAsset(alice, enterprise, { ...input, title: "other" }, image),
    "ASSET_OPERATION_CONFLICT",
  );
  pass("Publication exact receipt and conflicting identity");
  const original = await assetMedia(
    bob,
    enterprise,
    asset.id,
    asset.versionId,
    false,
  );
  assert.equal(hash(original.bytes), hash(image));
  const raw = await sharp(original.bytes)
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.equal(raw.info.channels, 4);
  assert(raw.data[3] < 255);
  const bytes = (
    await pool.query(
      "SELECT media FROM app_shared_asset_versions WHERE id=$1",
      [asset.versionId],
    )
  ).rows[0].media;
  assert.equal(await canReadMedia(bytes.key, alice), false);
  assert.equal(await canReadMedia(bytes.key, bob), false);
  pass(
    "Original alpha/hash preserved and generic /media cannot bypass organizational ACL",
  );
  const hidden: any = await publishAsset(
    alice,
    enterprise,
    { operationId: op(), collectionId: group.id, title: "组内图片" },
    image,
  );
  assert.equal((await library(bob, enterprise, query())).total, 1);
  await reject(
    () => getAsset(bob, enterprise, hidden.assetId),
    "ASSET_NOT_FOUND",
  );
  await reject(
    () => assetMedia(bob, enterprise, hidden.assetId, hidden.versionId),
    "ASSET_NOT_FOUND",
  );
  pass("Unauthorized groups denied metadata, total and bytes");
  const adoption = {
    operationId: op(),
    versions: [asset.versionId],
    x: 60,
    y: 80,
  };
  const adopted = await adoptAssets(bob, enterprise, adoption);
  assert.equal(adopted.artworkIds.length, 1);
  assert.deepEqual(await adoptAssets(bob, enterprise, adoption), adopted);
  const target = (
    await pool.query("SELECT * FROM app_artworks WHERE id=$1", [
      adopted.artworkIds[0],
    ])
  ).rows[0];
  const copied = await readManagedObject(target.image_url);
  assert.equal(hash(copied.bytes), hash(image));
  assert.equal(target.email, bob);
  assert.equal(target.prompt, "透明产品场景");
  pass(
    "Recipient independent copy, tenant project, recipe and original-operation replay",
  );
  const collision = { operationId: op(), versions: [asset.versionId] };
  const a = await adoptAssets(alice, enterprise, collision),
    b = await adoptAssets(bob, enterprise, collision);
  const rows = (
    await pool.query(
      "SELECT image_url FROM app_artworks WHERE id=ANY($1::text[])",
      [[...a.artworkIds, ...b.artworkIds]],
    )
  ).rows;
  assert.notEqual(rows[0].image_url, rows[1].image_url);
  assert.equal(
    hash((await readManagedObject(rows[0].image_url)).bytes),
    hash(image),
  );
  pass(
    "Two normalized-name-collision accounts never overwrite another recipient object",
  );
  const newer = await sharp({
      create: { width: 48, height: 36, channels: 4, background: "#112233" },
    })
      .png()
      .toBuffer(),
    versionInput = {
      ...input,
      operationId: op(),
      assetId: asset.id,
      expectedVersion: asset.version,
      title: "新版产品",
    };
  const version: any = await publishAsset(
    alice,
    enterprise,
    versionInput,
    newer,
  );
  assert.deepEqual(
    await publishAsset(alice, enterprise, versionInput, newer),
    version,
  );
  assert.equal(
    hash((await readManagedObject(target.image_url)).bytes),
    hash(image),
  );
  assert.equal(
    hash(
      (await assetMedia(bob, enterprise, asset.id, version.versionId, false))
        .bytes,
    ),
    hash(newer),
  );
  pass("Version ACK replay and immutable existing Canvas copy");

  const available = await service.assetUpdates(
    bob,
    enterprise,
    adopted.projectKey,
  );
  const candidate = available.find((v) => v.nodeId === target.id)!;
  assert(candidate);
  assert.equal(candidate.latestVersionId, version.versionId);
  const updateInput = {
    operationId: op(),
    versions: [version.versionId],
    projectKey: adopted.projectKey,
    update: {
      nodeId: target.id,
      expectedImage: target.image_url,
      expectedRevision: 0,
    },
  };
  const updated = await adoptAssets(bob, enterprise, updateInput);
  assert(updated.update?.applied);
  assert.deepEqual(await adoptAssets(bob, enterprise, updateInput), updated);
  const updatedNode = (
    await pool.query("SELECT * FROM app_artworks WHERE id=$1", [target.id])
  ).rows[0];
  assert.equal(updatedNode.image_url, target.image_url);
  assert.equal(
    hash(
      (await readManagedObject(updatedNode.canvas_image_version.image)).bytes,
    ),
    hash(newer),
  );
  assert.equal(
    (await service.assetUpdates(bob, enterprise, adopted.projectKey)).some(
      (v) => v.nodeId === target.id,
    ),
    false,
  );
  const { selectCanvasImageVersionTx } =
    await import("../src/lib/canvas/image-version-store");
  const { withFrozenCreation } = await import("../src/lib/saas/creation-scope");
  await withAssetScope(bob, enterprise, async (tx) => {
    await withFrozenCreation(
      {
        actorEmail: bob,
        scopeKind: "tenant",
        tenantId: enterprise,
        parentContext: adopted.projectKey,
      },
      () =>
        selectCanvasImageVersionTx(
          tx,
          bob,
          target.id,
          "initial",
          updatedNode.canvas_image_version.image,
          1,
        ),
    );
  });
  assert.equal(
    (
      await pool.query(
        "SELECT canvas_image_version FROM app_artworks WHERE id=$1",
        [target.id],
      )
    ).rows[0].canvas_image_version.image,
    target.image_url,
  );
  assert(
    (await service.assetUpdates(bob, enterprise, adopted.projectKey)).some(
      (v) => v.nodeId === target.id,
    ),
  );
  await reject(
    () => adoptAssets(bob, enterprise, { ...updateInput, operationId: op() }),
    "ASSET_TARGET_CHANGED",
  );
  pass(
    "Explicit same-node update, lost ACK, immutable base, native image history undo and stale CAS",
  );
  const concurrentInput = { operationId: op(), versions: [version.versionId] };
  const parallel = await Promise.all([
    adoptAssets(bob, enterprise, concurrentInput),
    adoptAssets(bob, enterprise, concurrentInput),
  ]);
  assert.deepEqual(parallel[0], parallel[1]);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*) n FROM app_shared_asset_adoptions WHERE operation_id=$1",
        [concurrentInput.operationId],
      )
    ).rows[0].n,
    "1",
  );
  pass("Concurrent same operation creates one graph and one original receipt");
  const oldDetail = await getAsset(bob, enterprise, asset.id, asset.versionId);
  assert.equal(oldDetail.versionId, asset.versionId);
  assert.equal(oldDetail.recipe?.prompt, input.recipe.prompt);
  assert(oldDetail.previewUrl?.includes(asset.versionId));
  assert(oldDetail.downloadUrl?.includes(asset.versionId));
  pass(
    "Old-version detail, preview and download all use the selected immutable version",
  );
  await reject(
    () =>
      adoptAssets(bob, enterprise, {
        operationId: op(),
        versions: [asset.versionId],
        projectKey: "tree:nonexistent",
      }),
    "ASSET_TARGET_SCOPE",
  );
  await pool.query(
    "UPDATE app_creation_contexts SET scope_kind='personal',tenant_id=NULL WHERE actor_email=$1 AND context_kind='project' AND context_id=$2",
    [bob, adopted.projectKey],
  );
  await reject(
    () =>
      adoptAssets(bob, enterprise, {
        operationId: op(),
        versions: [asset.versionId],
        projectKey: adopted.projectKey,
      }),
    "ASSET_TARGET_SCOPE",
  );
  pass(
    "Personal or missing Canvas cannot be silently moved into enterprise scope",
  );
  const latest = await getAsset(alice, enterprise, asset.id);
  await reject(
    () =>
      changeAsset(bob, enterprise, asset.id, {
        operationId: op(),
        expectedVersion: latest.version,
        action: "archive",
      }),
    "ASSET_MANAGEMENT_REQUIRED",
  );
  await changeAsset(alice, enterprise, asset.id, {
    operationId: op(),
    expectedVersion: latest.version,
    action: "archive",
  });
  await reject(
    () => assetMedia(bob, enterprise, asset.id, asset.versionId),
    "ASSET_ARCHIVED",
  );
  assert.deepEqual(await adoptAssets(bob, enterprise, adoption), adopted);
  assert.equal(
    hash((await readManagedObject(target.image_url)).bytes),
    hash(image),
  );
  pass(
    "Archive rejects new reads but original committed adoption remains recoverable",
  );
  const archived = await getAsset(alice, enterprise, asset.id);
  await changeAsset(alice, enterprise, asset.id, {
    operationId: op(),
    expectedVersion: archived.version,
    action: "restore",
  });
  await service.favoriteAsset(bob, enterprise, asset.id, true);
  assert.equal(
    (await library(bob, enterprise, query({ filter: "favorites" }))).total,
    1,
  );
  assert(
    (await library(bob, enterprise, query({ filter: "recent" }))).total > 0,
  );
  pass("Restore, favorites and recent usage persist");
  const src = "source-" + op();
  await writeStoredObject(image, "image/png", "shared-test/source.png");
  await registerMediaAsset(
    "shared-test/source.png",
    image,
    "image/png",
    false,
    alice,
  );
  await pool.query(
    "INSERT INTO app_artworks(id,email,title,image_url,category,status,prompt,origin,gradient) VALUES($1,$2,'源图','/media/shared-test/source.png','main','completed','不得隐式公开','canvas','')",
    [src, alice],
  );
  const fromSource: any = await publishAsset(alice, enterprise, {
    operationId: op(),
    collectionId: collection.id,
    title: "来源图",
    sourceId: src,
  });
  await pool.query("DELETE FROM app_artworks WHERE id=$1", [src]);
  await pool.query(
    "UPDATE app_enterprise_members SET membership_status='suspended' WHERE email=$1",
    [alice],
  );
  assert.equal(
    hash(
      (
        await assetMedia(
          bob,
          enterprise,
          fromSource.assetId,
          fromSource.versionId,
          false,
        )
      ).bytes,
    ),
    hash(image),
  );
  assert.equal(
    (await getAsset(bob, enterprise, fromSource.assetId)).recipe,
    null,
  );
  await reject(() => library(alice, enterprise, query()));
  pass(
    "Author source deletion and departure do not remove organization-owned version or expose prompt",
  );
  await pool.query(
    "UPDATE app_enterprise_members SET membership_status='active' WHERE email=$1",
    [alice],
  );
  const ownGroupCollection: any = await saveCollection(alice, enterprise, {
    operationId: op(),
    name: "创建者组素材",
    groups: ["operations"],
    managers: [],
  });
  await pool.query(
    "UPDATE app_identity_organizations SET organization=jsonb_build_object('homeGroup','ecommerce-production') WHERE enterprise_id=$1 AND subject_id=(SELECT subject_id FROM app_identity_subjects WHERE account_email=$2)",
    [enterprise, alice],
  );
  await reject(
    () => assetMedia(alice, enterprise, hidden.assetId, hidden.versionId),
    "ASSET_NOT_FOUND",
  );
  pass("Central group reassignment revokes original and preview access");
  assert.equal(
    (await library(alice, enterprise, query())).collections.some(
      (c) => c.id === ownGroupCollection.id,
    ),
    false,
  );
  pass(
    "Changing group also revokes implicit creator access to the former group collection",
  );
  await reject(
    () =>
      publishAsset(
        bob,
        enterprise,
        { operationId: op(), collectionId: collection.id, title: "坏图" },
        Buffer.from("<svg/>"),
      ),
    "ASSET_IMAGE_INVALID",
  );
  pass("Fake image bytes rejected without publication");
  const headers = {
      cookie: "nv_user=" + signUserSession(bob, Date.now()),
      origin: "http://fixture.local",
      "content-type": "application/json",
    },
    url = "http://fixture.local/api/shared-assets?enterpriseId=" + enterprise;
  assert.equal(
    (await sharedAssetHttp(new Request(url), "library")).status,
    401,
  );
  const good = await sharedAssetHttp(new Request(url, { headers }), "library");
  assert.equal(good.status, 200);
  assert.match(good.headers.get("cache-control") || "", /no-store/);
  assert.equal(
    (
      await sharedAssetHttp(
        new Request(url, {
          method: "POST",
          headers: { ...headers, origin: "https://evil.invalid" },
          body: "{}",
        }),
        "publish",
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await sharedAssetHttp(
        new Request(url.replace(enterprise, foreign), { headers }),
        "library",
      )
    ).status,
    403,
  );
  pass(
    "Actual native session, HTTP private headers, origin and enterprise boundaries",
  );

  const shown = await writeStoredObject(
    newer,
    "image/png",
    "shared-test/current.png",
  );
  await pool.query(
    "INSERT INTO app_artworks(id,email,title,image_url,category,status,prompt,origin,gradient,canvas_image_version,canvas_image_revision) VALUES($1,$2,'显示新版','/media/shared-test/source.png','main','completed','旧参数','canvas','',$3::jsonb,3)",
    [
      "current-source",
      alice,
      JSON.stringify({
        id: "current",
        image: "/media/shared-test/current.png",
        prompt: "当前版本提示词",
        ratio: "4:3",
        resolution: "2K",
      }),
    ],
  );
  const shownAsset: any = await publishAsset(alice, enterprise, {
    operationId: op(),
    collectionId: collection.id,
    title: "所见即入库",
    sourceId: "current-source",
    includeRecipe: true,
  });
  assert.equal(
    hash(
      (
        await assetMedia(
          bob,
          enterprise,
          shownAsset.assetId,
          shownAsset.versionId,
          false,
        )
      ).bytes,
    ),
    hash(newer),
  );
  assert.equal(
    (await getAsset(bob, enterprise, shownAsset.assetId)).recipe?.prompt,
    "当前版本提示词",
  );
  pass(
    "Publication freezes the currently displayed Canvas image, not its immutable original",
  );
  const { MEDIA_DIR } = await import("../src/lib/storage");
  const blocker = MEDIA_DIR + "/enterprise-assets/" + enterprise;
  await fs.rename(blocker, blocker + "-saved");
  await fs.writeFile(blocker, "fixture-write-block");
  const ioInput = {
    operationId: op(),
    collectionId: collection.id,
    title: "I/O恢复",
  };
  await assert.rejects(() => publishAsset(bob, enterprise, ioInput, image));
  assert.equal(
    (
      await pool.query(
        "SELECT state FROM app_shared_asset_operations WHERE operation_id=$1",
        [ioInput.operationId],
      )
    ).rows[0].state,
    "staging",
  );
  await fs.unlink(blocker);
  await fs.rename(blocker + "-saved", blocker);
  const recovered: any = await publishAsset(bob, enterprise, ioInput, image);
  assert.equal(
    hash(
      (
        await assetMedia(
          bob,
          enterprise,
          recovered.assetId,
          recovered.versionId,
          false,
        )
      ).bytes,
    ),
    hash(image),
  );
  pass(
    "Real storage failure keeps staging journal and retries the original publication",
  );
  const originalConnect: any = pool.connect;
  let dropped = false;
  pool.connect = function (this: typeof pool, callback?: any) {
    if (callback) return originalConnect.call(this, callback);
    return originalConnect.call(this).then((tx: any) => {
      const query = tx.query.bind(tx),
        release = tx.release.bind(tx);
      let mutating = false;
      tx.query = async (...args: any[]) => {
        const value = await query(...args);
        if (String(args[0]).includes("SET state='committed'")) mutating = true;
        if (String(args[0]) === "COMMIT" && mutating && !dropped) {
          dropped = true;
          throw Error("FIXTURE_COMMIT_ACK_LOST");
        }
        return value;
      };
      tx.release = (...args: any[]) => {
        tx.query = query;
        tx.release = release;
        return release(...args);
      };
      return tx;
    });
  } as any;
  const ackInput = { operationId: op(), versions: [version.versionId] };
  await assert.rejects(
    () => adoptAssets(bob, enterprise, ackInput),
    /FIXTURE_COMMIT_ACK_LOST/,
  );
  pool.connect = originalConnect;
  const ack = await adoptAssets(bob, enterprise, ackInput);
  assert.equal(ack.artworkIds.length, 1);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*) n FROM app_shared_asset_adoptions WHERE operation_id=$1",
        [ackInput.operationId],
      )
    ).rows[0].n,
    "1",
  );
  pass(
    "Actual PostgreSQL COMMIT with lost response recovers without a duplicate graph",
  );
  const currentCollection: any = await saveCollection(owner, enterprise, {
    operationId: op(),
    name: "分页目录",
    groups: [],
    managers: [],
  });
  for (let i = 0; i < 26; i++)
    await publishAsset(bob, enterprise, {
      operationId: op(),
      collectionId: currentCollection.id,
      title: "配方" + i,
      includeRecipe: true,
      recipe: { prompt: "测试配方" + i },
    });
  const first = await library(
      bob,
      enterprise,
      query({ collection: currentCollection.id }),
    ),
    second = await library(
      bob,
      enterprise,
      query({ collection: currentCollection.id, page: "2" }),
    );
  assert.equal(first.total, 26);
  assert.equal(first.items.length, 24);
  assert.equal(second.items.length, 2);
  assert.equal(
    new Set([...first.items, ...second.items].map((v) => v.id)).size,
    26,
  );
  pass(
    "Full authorized pagination across more than one page, including text recipes",
  );
  const multipart = new FormData();
  multipart.set(
    "data",
    JSON.stringify({
      operationId: op(),
      collectionId: collection.id,
      title: "HTTP图片",
    }),
  );
  multipart.set(
    "file",
    new Blob([new Uint8Array(image)], { type: "image/png" }),
    "product.png",
  );
  const uploaded = await sharedAssetHttp(
    new Request(url, {
      method: "POST",
      headers: { cookie: headers.cookie, origin: headers.origin },
      body: multipart,
    }),
    "publish",
  );
  assert.equal(uploaded.status, 200);
  const httpAsset = await uploaded.json();
  const mediaResponse = await sharedAssetHttp(
    new Request(
      url + "&versionId=" + httpAsset.versionId + "&variant=original",
      { headers },
    ),
    "media",
    httpAsset.assetId,
  );
  assert.equal(mediaResponse.status, 200);
  assert.equal(
    hash(new Uint8Array(await mediaResponse.arrayBuffer())),
    hash(image),
  );
  pass(
    "Actual multipart HTTP publication and protected original download preserve bytes",
  );

  const { assertCreationMediaInput } =
    await import("../src/lib/saas/creation-access");
  for (const reference of [
    target.image_url,
    updatedNode.canvas_image_version.image,
    target.id,
  ]) {
    await assert.rejects(() =>
      withFrozenCreation(
        { actorEmail: bob, scopeKind: "personal", tenantId: null },
        () => assertCreationMediaInput(bob, reference),
      ),
    );
    await assert.rejects(() =>
      withFrozenCreation(
        { actorEmail: bob, scopeKind: "tenant", tenantId: foreign },
        () => assertCreationMediaInput(bob, reference),
      ),
    );
    await withFrozenCreation(
      { actorEmail: bob, scopeKind: "tenant", tenantId: enterprise },
      () => assertCreationMediaInput(bob, reference),
    );
  }
  pass(
    "Copied original, updated media URL and node identity stay in the enterprise creation scope",
  );
  await pool.query(
    "INSERT INTO app_creation_contexts(actor_email,context_kind,context_id,scope_kind,tenant_id) VALUES($1,'media','current-source','tenant',$2)",
    [alice, foreign],
  );
  await reject(
    () =>
      publishAsset(alice, enterprise, {
        operationId: op(),
        collectionId: collection.id,
        title: "外企节点",
        sourceId: "current-source",
      }),
    "ASSET_SOURCE_SCOPE",
  );
  await pool.query(
    "UPDATE app_creation_contexts SET scope_kind='legacy_unconfirmed',tenant_id=NULL WHERE actor_email=$1 AND context_id='current-source'",
    [alice],
  );
  await reject(
    () =>
      publishAsset(alice, enterprise, {
        operationId: op(),
        collectionId: collection.id,
        title: "未知节点",
        sourceId: "current-source",
      }),
    "ASSET_SOURCE_SCOPE",
  );
  pass(
    "Node-id-only tenant provenance and explicitly unconfirmed legacy sources are not republished",
  );
  const images = await library(
    bob,
    enterprise,
    query({ collection: currentCollection.id, type: "image" }),
  );
  assert.equal(images.total, 0);
  assert.equal(
    (
      await library(
        bob,
        enterprise,
        query({ collection: currentCollection.id, type: "recipe" }),
      )
    ).total,
    26,
  );
  await assert.rejects(() =>
    library(bob, enterprise, query({ collection: "bad" })),
  );
  pass(
    "Image/recipe filtering and invalid collection identity stay consistent with pagination",
  );
  const metadata = await getAsset(bob, enterprise, recovered.assetId),
    metadataInput = {
      operationId: op(),
      action: "metadata",
      expectedVersion: metadata.version,
      title: "已整理",
      tags: ["复用"],
    };
  await changeAsset(bob, enterprise, metadata.id, metadataInput);
  await changeAsset(bob, enterprise, metadata.id, metadataInput);
  await reject(
    () =>
      changeAsset(bob, enterprise, metadata.id, {
        ...metadataInput,
        operationId: op(),
      }),
    "ASSET_VERSION_CONFLICT",
  );
  assert.equal(
    (await library(bob, enterprise, query({ q: "复用" }))).items.some(
      (v) => v.id === metadata.id,
    ),
    true,
  );
  pass("Metadata CAS, original-operation recovery and searchable tags");
  const { sweepSharedAssetStages } =
    await import("../src/lib/shared-assets/staging");
  const abandoned = op(),
    prefix = "shared-asset-copies/" + enterprise + "/abandoned/" + abandoned,
    key = prefix + "/0.png";
  await writeStoredObject(image, "image/png", key);
  await pool.query(
    "INSERT INTO app_shared_asset_operations(enterprise_id,actor,operation_id,fingerprint,kind,object_keys,result,expires_at) VALUES($1,$2,$3,'fixture','adopt',$4::jsonb,$5::jsonb,now()-interval '2 days')",
    [
      enterprise,
      bob,
      abandoned,
      JSON.stringify([key]),
      JSON.stringify({ prefix }),
    ],
  );
  await sweepSharedAssetStages(20);
  assert.equal(
    (
      await pool.query(
        "SELECT state FROM app_shared_asset_operations WHERE operation_id=$1",
        [abandoned],
      )
    ).rows[0].state,
    "cleaned",
  );
  await assert.rejects(() => readManagedObject("/media/" + key));
  assert.equal(
    hash(
      (
        await assetMedia(
          bob,
          enterprise,
          recovered.assetId,
          recovered.versionId,
          false,
        )
      ).bytes,
    ),
    hash(image),
  );
  await pool.query(
    "UPDATE app_shared_asset_operations SET expires_at=now()-interval '2 days' WHERE operation_id=$1",
    [ackInput.operationId],
  );
  await sweepSharedAssetStages(20);
  assert.deepEqual(await adoptAssets(bob, enterprise, ackInput), ack);
  pass(
    "Expired staging compensation removes only uncommitted bytes and never a lost-ACK success",
  );
  const batch = await adoptAssets(bob, enterprise, {
    operationId: op(),
    versions: first.items.map((v) => v.versionId),
  });
  assert.equal(batch.textIds.length, 24);
  assert.equal(batch.sources.length, 24);
  assert.equal(
    (
      await pool.query(
        "SELECT count(*) n FROM app_creation_links WHERE target_type='text-node' AND relation='output' AND target_id=ANY($1::text[])",
        [batch.textIds],
      )
    ).rows[0].n,
    "24",
  );
  pass(
    "A full visible page of 24 recipes forms one batch with all node outputs recorded",
  );
  assert.equal(network, 0);
  console.log(
    `SHARED_ASSETS=PASS CHECKS=${checks} REAL_ENTERPRISE=YES REAL_PG=YES REAL_BYTES=YES SUPPLIER_CALLS=0`,
  );
})()
  .finally(async () => {
    await closeDatabasePools();
    console.log("DATABASE_POOLS=CLOSED");
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
