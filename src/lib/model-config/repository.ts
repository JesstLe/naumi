import {canonicalConfig,modelConfigDigest,decodeModelSnapshot} from "./snapshot-value";
export {canonicalConfig,modelConfigDigest} from "./snapshot-value";
import "server-only";
import { createHmac, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { settingsSecret } from "../settings-secret";
import { registerProviderCapacities } from "./capacity";
import {freezeManagedVideoCapability} from "../video/frozen-capability";
import {ensureVideoDefaultsSchema} from "@/lib/video/model-defaults-schema";

import {ensureSupplierVideoSchema} from "@/lib/supplier-models/video-schema";

import {validateModelConfig,type ValidationOptions} from "./schema";
import {ensureModelSchema} from "@/lib/model-config/storage-schema";
import {draftUpstreamFromRow,draftPublicModelFromRow} from './draft-row-values';

import { ModelConfigError, type ModelConfig, type ModelConfigRepository, type ModelDraft, type ModelPublication, type ModelSnapshot, type PublicationPhase } from "./types";
function requireActor(actor: string) { if (typeof actor !== "string" || !actor.trim() || actor.length > 254) throw new ModelConfigError("INVALID_CONFIG", "操作者无效"); }
function requireUUID(id: string) { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new ModelConfigError("INVALID_CONFIG", "操作编号无效"); }
function requireVersion(version: number) { if (!Number.isSafeInteger(version) || version < 1) throw new ModelConfigError("INVALID_CONFIG", "配置版本无效"); }
function publication(row: any): ModelPublication { return { id: row.id, version: Number(row.version), digest: row.digest, phase: row.phase as PublicationPhase, ...(row.error_code ? { errorCode: row.error_code } : {}) }; }

async function checkCredentials(tx: PoolClient, config: ModelConfig) {
  for (const p of config.providers) if (p.credentialRef) {
    const found = await tx.query("SELECT 1 FROM app_model_credentials WHERE id=$1 AND provider_id=$2", [p.credentialRef, p.id]);
    if (!found.rowCount) throw new ModelConfigError("INVALID_CREDENTIAL", "供应商凭据不存在或不属于该供应商", 400, [`providers.${p.id}.credentialRef`]);
  }
}
async function writeDraft(tx: PoolClient, draftId: string, config: ModelConfig) {
  for (const table of ["image_presets", "fixed_costs", "business", "bindings", "public_models", "rules", "candidates", "pools", "upstreams", "providers"]) await tx.query(`DELETE FROM app_model_${table} WHERE draft_id=$1`, [draftId]);
  for (const [i, p] of Array.from(config.providers.entries())) await tx.query("INSERT INTO app_model_providers(draft_id,id,position,name,protocol,base_url,credential_ref,enabled,timeout_ms,max_concurrent,options) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)", [draftId,p.id,i,p.name,p.protocol,p.baseUrl,p.credentialRef || null,p.enabled,p.timeoutMs,p.maxConcurrent,p.options ? JSON.stringify(p.options) : null]);
  for (const [i, u] of Array.from(config.upstreamModels.entries())) await tx.query("INSERT INTO app_model_upstreams(draft_id,id,position,provider_id,model,label,modality,enabled,capabilities,parameter_map,cost_ref,procurement) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12::jsonb)", [draftId,u.id,i,u.providerId,u.model,u.label,u.modality,u.enabled,JSON.stringify(u.capabilities),JSON.stringify(u.parameterMap),u.costRef || null,u.procurement ? JSON.stringify(u.procurement) : null]);
  for (const [i, p] of Array.from(config.pools.entries())) {
    await tx.query("INSERT INTO app_model_pools(draft_id,id,position,modality,strategy) VALUES($1,$2,$3,$4,$5)", [draftId,p.id,i,p.modality,p.strategy]);
    for (const [j, u] of Array.from(p.candidates.entries())) await tx.query("INSERT INTO app_model_candidates(draft_id,pool_id,upstream_id,position) VALUES($1,$2,$3,$4)", [draftId,p.id,u,j]);
    for (const [j, r] of Array.from(p.rules.entries())) await tx.query("INSERT INTO app_model_rules(draft_id,pool_id,id,position,priority,conditions,requirements) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)", [draftId,p.id,r.id,j,r.priority,JSON.stringify(r.when),JSON.stringify(r.require)]);
  }
  for (const [i, m] of Array.from(config.publicModels.entries())) await tx.query("INSERT INTO app_model_public_models(draft_id,id,position,label,modality,enabled,visible,upstream_target,pool_target,tool_scope,display_resolutions,supplier_routing,previous_ids) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13::jsonb)", [draftId,m.id,i,m.label,m.modality,m.enabled,m.visible,m.target.type === "upstream" ? m.target.id : null,m.target.type === "pool" ? m.target.id : null,m.toolScope ? JSON.stringify(m.toolScope) : null,m.displayResolutions ? JSON.stringify(m.displayResolutions) : null,m.supplierRouting ? JSON.stringify(m.supplierRouting) : null,m.previousIds ? JSON.stringify(m.previousIds) : null]);
  if (config.business) await tx.query("INSERT INTO app_model_business(draft_id,config) VALUES($1,$2::jsonb)", [draftId,JSON.stringify(config.business)]);
  if (config.defaultImagePreset) await tx.query("INSERT INTO app_model_image_presets(draft_id,config) VALUES($1,$2::jsonb)", [draftId,JSON.stringify(config.defaultImagePreset)]);
  if (config.fixedMonthlyCosts) await tx.query("INSERT INTO app_model_fixed_costs(draft_id,config) VALUES($1,$2::jsonb)", [draftId,JSON.stringify(config.fixedMonthlyCosts)]);
  for (const [purpose, model] of Object.entries(config.bindings)) await tx.query("INSERT INTO app_model_bindings(draft_id,id,public_model_id) VALUES($1,$2,$3)", [draftId,purpose,model]);
}
async function readDraft(tx: PoolClient, row: any): Promise<ModelDraft> {
  const read = async (table: string) => (await tx.query(`SELECT * FROM app_model_${table} WHERE draft_id=$1 ORDER BY ${table === "bindings" ? "id" : "position"}`, [row.id])).rows;
  // A single transaction uses one pg connection: preserve sequential reads on that connection.
  const providers = await read("providers"), upstreams = await read("upstreams"), publics = await read("public_models"), pools = await read("pools"), candidates = await read("candidates"), rules = await read("rules"), bindings = await read("bindings");
  const config: ModelConfig = { schemaVersion: 1,
    providers: providers.map(p => ({ id: p.id, name: p.name, protocol: p.protocol, baseUrl: p.base_url, ...(p.credential_ref ? { credentialRef: p.credential_ref } : {}), enabled: p.enabled, timeoutMs: p.timeout_ms, maxConcurrent: p.max_concurrent, ...(p.options ? { options: p.options } : {}) })),
    upstreamModels: upstreams.map(draftUpstreamFromRow),
    publicModels: publics.map(draftPublicModelFromRow),
    pools: pools.map(p => ({ id: p.id, modality: p.modality, strategy: p.strategy, candidates: candidates.filter(c => c.pool_id === p.id).map(c => c.upstream_id), rules: rules.filter(r => r.pool_id === p.id).map(r => ({ id: r.id, priority: r.priority, when: r.conditions, require: r.requirements })) })),
    bindings: Object.fromEntries(bindings.map(b => [b.id, b.public_model_id])),
  };
  const business = (await tx.query("SELECT config FROM app_model_business WHERE draft_id=$1", [row.id])).rows[0];
  if (business) config.business = business.config;
  const monthly = (await tx.query("SELECT config FROM app_model_fixed_costs WHERE draft_id=$1", [row.id])).rows[0];
  if (monthly) config.fixedMonthlyCosts = monthly.config;
  const preset = (await tx.query("SELECT config FROM app_model_image_presets WHERE draft_id=$1", [row.id])).rows[0];
  if (preset) config.defaultImagePreset = preset.config;
  return { id: row.id, revision: Number(row.revision), basedOnVersion: Number(row.based_on_version), config };
}

export function createModelRepository(deps: ValidationOptions & { pool: Pool; initialize: (tx: PoolClient) => Promise<ModelConfig>; ensureSchema?: () => Promise<void> }): ModelConfigRepository {
  const immutableVersions = new Map<number, Promise<ModelSnapshot>>();
  const ensure = async () => { await deps.ensureSchema?.(); await ensureModelSchema(deps.pool);await ensureVideoDefaultsSchema(deps.pool);await ensureSupplierVideoSchema(deps.pool); };
  const freezeVideo=async(tx:PoolClient,value:ModelSnapshot)=>{
    for(const upstream of value.config.upstreamModels.filter(model=>model.modality==="video")){
      const provider=value.config.providers.find(item=>item.id===upstream.providerId)!;
      await freezeManagedVideoCapability(value,upstream,provider,tx);
    }
  };
  const transaction = async <T>(run: (tx: PoolClient) => Promise<T>, global = false) => {
    const tx = await deps.pool.connect();
    try { await tx.query("BEGIN"); if (global) await tx.query("SELECT pg_advisory_xact_lock(hashtext('naumi-model-config'))"); const result = await run(tx); await tx.query("COMMIT"); return result; }
    catch (error) { await tx.query("ROLLBACK"); throw error; } finally { tx.release(); }
  };
  const snapshot = (row: any): ModelSnapshot => decodeModelSnapshot(row,deps);
  const rememberVersion = (version: number, pending: Promise<ModelSnapshot>) => {
    immutableVersions.delete(version);
    immutableVersions.set(version, pending);
    if (immutableVersions.size > 64) immutableVersions.delete(immutableVersions.keys().next().value!);
  };
  const selectCurrent = async (sql: Pool | PoolClient) => (await sql.query("SELECT v.* FROM app_model_config_state s JOIN app_model_config_versions v ON v.version=s.active_version WHERE singleton=true")).rows[0];
  // Pointer-only read: skips transferring/detoasting JSONB, Zod validation and SHA-256 on warm cache hits.
  const selectCurrentMeta = async (sql: Pool | PoolClient) => (await sql.query("SELECT v.version,v.digest FROM app_model_config_state s JOIN app_model_config_versions v ON v.version=s.active_version WHERE singleton=true")).rows[0];
  const selectPublication = async (sql: Pool | PoolClient, id: string) => (await sql.query("SELECT p.*,v.digest FROM app_model_publications p JOIN app_model_config_versions v ON p.version=v.version WHERE p.id=$1", [id])).rows[0];
  const repo: ModelConfigRepository = {
    async current() {
      try {
        await ensure();
        const meta = await selectCurrentMeta(deps.pool);
        if (meta) {
          const ver = Number(meta.version);
          if (Number.isSafeInteger(ver) && ver >= 1) {
            const cached = immutableVersions.get(ver);
            if (cached) {
              rememberVersion(ver, cached);
              const resolved = await cached;
              if (resolved.digest === meta.digest) return structuredClone(resolved);
            }
          }
          const existing = await selectCurrent(deps.pool);
          if (existing) {
            const decoded = snapshot(existing);
            rememberVersion(decoded.version, Promise.resolve(decoded));
            return structuredClone(decoded);
          }
        }
        const initialized = await transaction(async tx => {
          const found = await selectCurrent(tx); if (found) return snapshot(found);
          if ((await tx.query("SELECT 1 FROM app_model_config_state WHERE singleton=true")).rowCount) throw new Error("missing active version");
          const config = validateModelConfig(await deps.initialize(tx), deps); await checkCredentials(tx, config);
          const id = randomUUID(), digest = modelConfigDigest(config);
          const row = (await tx.query("INSERT INTO app_model_config_versions(operation_id,actor,reason,config,digest) VALUES($1,'system','现行模型配置导入',$2::jsonb,$3) RETURNING *", [id,JSON.stringify(config),digest])).rows[0];
          await tx.query("INSERT INTO app_model_publications(id,version,expected_version,request_fingerprint,phase) VALUES($1,$2,0,'bootstrap','applied')", [id,row.version]);
          await tx.query("INSERT INTO app_model_config_state(singleton,active_version) VALUES(true,$1)", [row.version]);
          await registerProviderCapacities(tx, config);
          await freezeVideo(tx,snapshot(row));
          return snapshot(row);
        }, true);
        rememberVersion(initialized.version, Promise.resolve(initialized));
        return structuredClone(initialized);
      } catch (error) {
        if (error instanceof ModelConfigError && error.code === "CONFIG_NOT_READY") throw error;
        throw new ModelConfigError("CONFIG_UNAVAILABLE", "模型配置暂时不可用，请稍后重试", 503);
      }
    },
    async byVersion(version) {
      requireVersion(version); await ensure();
      let pending = immutableVersions.get(version);
      if (!pending) {
        pending = deps.pool.query("SELECT * FROM app_model_config_versions WHERE version=$1", [version]).then(result => snapshot(result.rows[0])).catch(error => { if (immutableVersions.get(version) === pending) immutableVersions.delete(version); throw error; });
        rememberVersion(version, pending);
      } else { rememberVersion(version, pending); }
      // Versions are append-only; the active pointer is always read separately.
      // Return a private copy so callers cannot mutate another task's retained state.
      return structuredClone(await pending);
    },
    async draft(actor) {
      requireActor(actor); const current = await repo.current();
      return transaction(async tx => {
        const row = (await tx.query("INSERT INTO app_model_drafts(id,revision,based_on_version,actor) VALUES($1,1,$2,$3) ON CONFLICT(actor) DO NOTHING RETURNING *", [randomUUID(),current.version,actor])).rows[0];
        if (row) { await writeDraft(tx, row.id, current.config); return { id: row.id, revision: 1, basedOnVersion: current.version, config: current.config }; }
        const existing = (await tx.query("SELECT * FROM app_model_drafts WHERE actor=$1 FOR UPDATE", [actor])).rows[0];
        return readDraft(tx, existing);
      });
    },
    async saveDraft(input) {
      requireUUID(input.id); requireActor(input.actor); requireVersion(input.expectedRevision); const config = validateModelConfig(input.config, deps); await ensure();
      return transaction(async tx => {
        const row = (await tx.query("SELECT * FROM app_model_drafts WHERE id=$1 FOR UPDATE", [input.id])).rows[0];
        if (!row || row.actor !== input.actor) throw new ModelConfigError("DRAFT_UNAVAILABLE", "草稿不可用", 404);
        if (Number(row.revision) !== input.expectedRevision) throw new ModelConfigError("DRAFT_CONFLICT", "草稿已更新，请刷新后重试", 409);
        await checkCredentials(tx, config); await writeDraft(tx, input.id, config);
        const updated = (await tx.query("UPDATE app_model_drafts SET revision=revision+1,updated_at=now() WHERE id=$1 RETURNING *", [input.id])).rows[0];
        return { id: row.id, revision: Number(updated.revision), basedOnVersion: Number(row.based_on_version), config };
      });
    },
    async saveOnboardingDraft(input){
      requireUUID(input.initialId);requireActor(input.actor);requireVersion(input.expectedVersion);requireVersion(input.expectedRevision);
      const config=validateModelConfig(input.config,deps);await ensure();
      return transaction(async tx=>{
        await tx.query("SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='5s'");
        // As in markApplied, take the active pointer before the draft row.
        const active=(await tx.query('SELECT active_version FROM app_model_config_state WHERE singleton=true FOR SHARE')).rows[0];
        if(Number(active?.active_version)!==input.expectedVersion)throw new ModelConfigError('CONFIG_CONFLICT','模型或计费版本已变化，请刷新核对后继续',409);
        const created=input.expectedRevision===1&&(await tx.query(`INSERT INTO app_model_drafts(id,revision,based_on_version,actor)
          VALUES($1,2,$2,$3) ON CONFLICT DO NOTHING RETURNING id`,[input.initialId,input.expectedVersion,input.actor])).rows[0];
        const row=created|| (await tx.query('SELECT id,revision,based_on_version FROM app_model_drafts WHERE actor=$1 FOR UPDATE',[input.actor])).rows[0];
        if(!row||(!created&&(Number(row.revision)!==input.expectedRevision||Number(row.based_on_version)!==input.expectedVersion)))
          throw new ModelConfigError('DRAFT_CONFLICT','创建草稿已改变，请重新打开草稿后继续',409);
        await checkCredentials(tx,config);await writeDraft(tx,row.id,config);
        if(!created)await tx.query('UPDATE app_model_drafts SET revision=revision+1,updated_at=now() WHERE id=$1',[row.id]);
        return {id:row.id,revision:input.expectedRevision+1,basedOnVersion:input.expectedVersion,config};
      });
    },
    async stage(input) {
      requireUUID(input.id); requireUUID(input.draftId); requireActor(input.actor); requireVersion(input.expectedRevision); requireVersion(input.expectedVersion);
      if (typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 500) throw new ModelConfigError("INVALID_CONFIG", "请填写发布原因");
      const fingerprint = createHmac("sha256", settingsSecret()).update(canonicalConfig(input)).digest("hex");
      await ensure();
      return transaction(async tx => {
        const previous = await selectPublication(tx, input.id);
        if (previous) { if (previous.request_fingerprint !== fingerprint) throw new ModelConfigError("OPERATION_CONFLICT", "操作编号已用于其他发布", 409); return publication(previous); }
        const pending = (await tx.query("SELECT id FROM app_model_publications WHERE phase NOT IN ('applied','failed') LIMIT 1")).rows[0];
        if (pending) throw new ModelConfigError("PUBLICATION_PENDING", "已有发布结果待核对，请先恢复该操作", 409);
        const active = await selectCurrent(tx);
        if (!active || Number(active.version) !== input.expectedVersion) throw new ModelConfigError("CONFIG_CONFLICT", "配置已被更新，请刷新后重新发布", 409);
        const row = (await tx.query("SELECT * FROM app_model_drafts WHERE id=$1 FOR UPDATE", [input.draftId])).rows[0];
        if (!row || row.actor !== input.actor || Number(row.revision) !== input.expectedRevision) throw new ModelConfigError("DRAFT_CONFLICT", "草稿已更新或不可用", 409);
        // A draft saved before other publications landed carries their base state and
        // silently reverts them on publish. Require an explicit opt-in for that.
        if (Number(row.based_on_version) < Number(active.version) && input.acceptStaleBase !== true)
          throw new ModelConfigError("PUBLISH_STALE_DRAFT_BASE", `草稿基于旧版本 v${row.based_on_version}（当前 v${active.version}），可能携带已过时改动；请刷新后台基于当前版本重建草稿，或确认后携带 acceptStaleBase 重试`, 409);
        const config = validateModelConfig((await readDraft(tx, row)).config, deps); await checkCredentials(tx, config); const digest = modelConfigDigest(config);
        const version = (await tx.query("INSERT INTO app_model_config_versions(operation_id,actor,reason,config,digest) VALUES($1,$2,$3,$4::jsonb,$5) RETURNING version", [input.id,input.actor,input.reason,JSON.stringify(config),digest])).rows[0].version;
        await tx.query("INSERT INTO app_model_publications(id,version,expected_version,request_fingerprint,phase) VALUES($1,$2,$3,$4,'staged')", [input.id,version,input.expectedVersion,fingerprint]);
        return publication({ id: input.id, version, digest, phase: "staged" });
      }, true);
    },
    async publication(id) { requireUUID(id); await ensure(); const row = await selectPublication(deps.pool, id); if (!row) throw new ModelConfigError("PUBLICATION_UNAVAILABLE", "发布记录不存在", 404); return publication(row); },
    async stageRestore(input) {
      requireUUID(input.id); requireActor(input.actor); requireVersion(input.expectedVersion); requireVersion(input.targetVersion);
      if (typeof input.reason !== "string" || !input.reason.trim() || input.reason.length > 500) throw new ModelConfigError("INVALID_CONFIG", "请填写恢复原因");
      const fingerprint = createHmac("sha256", settingsSecret()).update(canonicalConfig({ type: "restore", ...input })).digest("hex");
      await ensure();
      return transaction(async tx => {
        const previous = await selectPublication(tx, input.id);
        if (previous) { if (previous.request_fingerprint !== fingerprint) throw new ModelConfigError("OPERATION_CONFLICT", "操作编号已用于其他发布", 409); return publication(previous); }
        if ((await tx.query("SELECT 1 FROM app_model_publications WHERE phase NOT IN ('applied','failed') LIMIT 1")).rowCount) throw new ModelConfigError("PUBLICATION_PENDING", "已有发布结果待核对", 409);
        const active = await selectCurrent(tx);
        if (!active || Number(active.version) !== input.expectedVersion) throw new ModelConfigError("CONFIG_CONFLICT", "配置已被更新，请刷新后重新恢复", 409);
        const old = snapshot((await tx.query("SELECT * FROM app_model_config_versions WHERE version=$1", [input.targetVersion])).rows[0]);
        await checkCredentials(tx, old.config);
        const row = (await tx.query("INSERT INTO app_model_config_versions(operation_id,actor,reason,config,digest) VALUES($1,$2,$3,$4::jsonb,$5) RETURNING version", [input.id,input.actor,input.reason,JSON.stringify(old.config),old.digest])).rows[0];
        await tx.query("INSERT INTO app_model_publications(id,version,expected_version,request_fingerprint,phase) VALUES($1,$2,$3,$4,'staged')", [input.id,row.version,input.expectedVersion,fingerprint]);
        return publication({ id: input.id, version: row.version, digest: old.digest, phase: "staged" });
      }, true);
    },
    async history(limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ModelConfigError("INVALID_CONFIG", "记录数量无效");
      await ensure(); const { rows } = await deps.pool.query("SELECT p.*,v.digest,v.actor,v.reason,v.created_at FROM app_model_publications p JOIN app_model_config_versions v ON p.version=v.version ORDER BY v.version DESC LIMIT $1", [limit]);
      return rows.map(row => ({ ...publication(row), actor: row.actor, reason: row.reason, createdAt: row.created_at.toISOString() }));
    },
    async markApplied(id, digest, publishedDraftId) {
      requireUUID(id); if (publishedDraftId !== undefined) requireUUID(publishedDraftId); await ensure();
      return transaction(async tx => {
        const row = await selectPublication(tx, id);
        if (!row || row.digest !== digest) throw new ModelConfigError("DIGEST_MISMATCH", "发布摘要不一致", 409);
        if (row.phase === "applied") return snapshot((await tx.query("SELECT * FROM app_model_config_versions WHERE version=$1", [row.version])).rows[0]);
        if (row.phase === "failed") throw new ModelConfigError("PUBLICATION_FAILED", "该发布已失败，请创建新的操作", 409);
        const changed = await tx.query("UPDATE app_model_config_state SET active_version=$1 WHERE singleton=true AND active_version=$2", [row.version,row.expected_version]);
        if (!changed.rowCount) throw new ModelConfigError("CONFIG_CONFLICT", "配置已被更新，不能覆盖其他发布", 409);
        await tx.query("UPDATE app_model_publications SET phase='applied',error_code=NULL,updated_at=now() WHERE id=$1", [id]);
        const versionRow = (await tx.query("SELECT * FROM app_model_config_versions WHERE version=$1", [row.version])).rows[0];
        // Only publish owns a source draft. A historical restore never rebases
        // one, even when its contents match the restored snapshot. The publish
        // use case supplies the same draft ID validated by stage's fingerprint.
        const draftRow = publishedDraftId === undefined ? undefined : (await tx.query("SELECT * FROM app_model_drafts WHERE id=$1 AND actor=$2 FOR UPDATE", [publishedDraftId,versionRow.actor])).rows[0];
        if (draftRow && Number(draftRow.based_on_version) < Number(versionRow.version)) {
          const draft = await readDraft(tx, draftRow);
          let matches = false;
          try { matches = modelConfigDigest(validateModelConfig(draft.config, deps)) === versionRow.digest; } catch { /* Never overwrite or rebase an invalid/unpublished edit. */ }
          if (matches) await tx.query("UPDATE app_model_drafts SET based_on_version=$2,revision=revision+1,updated_at=now() WHERE id=$1", [draftRow.id,versionRow.version]);
        }
        await registerProviderCapacities(tx, versionRow.config);
        await freezeVideo(tx,snapshot(versionRow));
        await tx.query("INSERT INTO app_bi_access_log(id,actor,action,target_email,section) VALUES($1,$2,'model-config-publish','','models')", [`model-publication:${id}`,versionRow.actor]);
        return snapshot(versionRow);
      }, true);
    },
    async setPhase(id, phase, errorCode) {
      requireUUID(id); if (!["staged", "preparing", "activating", "failed", "unknown"].includes(phase) || errorCode && !/^[A-Z0-9_]{1,80}$/.test(errorCode)) throw new ModelConfigError("INVALID_CONFIG", "发布状态无效");
      await ensure();
      await deps.pool.query("UPDATE app_model_publications SET phase=$2,error_code=$3,updated_at=now() WHERE id=$1 AND phase NOT IN ('applied','failed')", [id,phase,errorCode || null]);
      return repo.publication(id);
    },
  };
  return repo;
}
