import "server-only";
import { getPool } from "@/platform/db/pool";
import { ensureIdentitySchema } from "../enterprise/identity/schema";
import { ensureSchema } from "../persistence/schema";
import { ensureMediaSchema } from "../media-assets-schema";
import { ensureCreationSchema } from "../saas/creation-schema";
import { ensureVideoNodeSchema } from "../canvas/video-node-repository";
import { ensureImagePromptSchema } from "../canvas/image-prompt-repository";
import { ensureCanvasImageVersions } from "../canvas/image-version-store";
let ready: Promise<void> | undefined;
export async function ensureSharedAssetSchema() {
  if (!ready)
    ready = (async () => {
      await ensureSchema();
      await ensureIdentitySchema();
      await ensureMediaSchema();
      await ensureCreationSchema();
      await ensureVideoNodeSchema();
      await ensureImagePromptSchema();
      await ensureCanvasImageVersions();
      await getPool().query(`
 CREATE TABLE IF NOT EXISTS app_shared_collections(id uuid PRIMARY KEY,enterprise_id uuid NOT NULL,name text NOT NULL,groups jsonb NOT NULL DEFAULT '[]',managers jsonb NOT NULL DEFAULT '[]',creator text NOT NULL,version integer NOT NULL DEFAULT 1,created_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS shared_collections_enterprise ON app_shared_collections(enterprise_id,id);
 CREATE TABLE IF NOT EXISTS app_shared_assets(id uuid PRIMARY KEY,enterprise_id uuid NOT NULL,collection_id uuid NOT NULL REFERENCES app_shared_collections(id),title text NOT NULL,tags jsonb NOT NULL DEFAULT '[]',creator text NOT NULL,creator_subject uuid,status text NOT NULL DEFAULT 'active' CHECK(status IN('active','archived')),version integer NOT NULL DEFAULT 1,current_version uuid,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE INDEX IF NOT EXISTS shared_assets_list ON app_shared_assets(enterprise_id,status,updated_at DESC,id);
 CREATE TABLE IF NOT EXISTS app_shared_asset_versions(id uuid PRIMARY KEY,asset_id uuid NOT NULL REFERENCES app_shared_assets(id),revision integer NOT NULL,media jsonb,recipe jsonb,source jsonb NOT NULL,creator text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(asset_id,revision));
 CREATE TABLE IF NOT EXISTS app_shared_asset_operations(enterprise_id uuid NOT NULL,actor text NOT NULL,operation_id uuid NOT NULL,fingerprint text NOT NULL,kind text NOT NULL,state text NOT NULL DEFAULT 'staging' CHECK(state IN('staging','committed','cleanup_pending','cleaned')),object_keys jsonb NOT NULL DEFAULT '[]',result jsonb,created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL DEFAULT now()+interval '1 day',PRIMARY KEY(enterprise_id,actor,operation_id));
 CREATE INDEX IF NOT EXISTS shared_asset_stage_expiry ON app_shared_asset_operations(expires_at) WHERE state<>'committed';
 CREATE TABLE IF NOT EXISTS app_shared_asset_usage(enterprise_id uuid NOT NULL,actor text NOT NULL,asset_id uuid NOT NULL REFERENCES app_shared_assets(id),favorite boolean NOT NULL DEFAULT false,last_used_at timestamptz,PRIMARY KEY(enterprise_id,actor,asset_id));
 CREATE TABLE IF NOT EXISTS app_shared_asset_adoptions(enterprise_id uuid NOT NULL,actor text NOT NULL,operation_id uuid NOT NULL,asset_id uuid NOT NULL REFERENCES app_shared_assets(id),version_id uuid NOT NULL REFERENCES app_shared_asset_versions(id),project_key text NOT NULL,node_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(enterprise_id,actor,operation_id,version_id));
 CREATE TABLE IF NOT EXISTS app_shared_asset_events(id bigserial PRIMARY KEY,enterprise_id uuid NOT NULL,actor text NOT NULL,kind text NOT NULL,target_id uuid NOT NULL,operation_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
 `);
    })().catch((error) => {
      ready = undefined;
      throw error;
    });
  await ready;
}
