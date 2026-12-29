import "server-only";
import { randomUUID } from "node:crypto";
import { databaseSchemaReadiness } from "@/platform/db/schema-readiness";
import { dbEnabled, getPool } from "@/platform/db/pool";
import { ensureSchema } from "@/lib/persistence/schema";
import { BUILTIN_ROLE_SEEDS } from "./contracts";

export class OrgRbacError extends Error {
  constructor(message: string, readonly status = 400, readonly code = "ORG_RBAC_ERROR") {
    super(message);
  }
}

/**
 * Additive, idempotent DDL for Naumi organization directory, RBAC roles,
 * supervisor visibility policies, data scopes, DingTalk sync runs, and audit logs.
 * Never alters or drops any existing app_users / billing / artwork columns.
 */
export async function ensureOrgRbacSchema(): Promise<void> {
  if (!dbEnabled) return;
  const pool = getPool();
  const state = databaseSchemaReadiness(pool, "org-rbac-v1");
  await ensureSchema();
  if (!state.pending) {
    state.pending = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS app_org_departments (
          id            uuid PRIMARY KEY,
          parent_id     uuid REFERENCES app_org_departments(id) ON DELETE RESTRICT,
          ancestors     text NOT NULL DEFAULT '',
          name          text NOT NULL,
          leader_email  text,
          leader_name   text NOT NULL DEFAULT '',
          ding_dept_id  text UNIQUE,
          sort_order    integer NOT NULL DEFAULT 20,
          status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
          created_at    timestamptz NOT NULL DEFAULT now(),
          updated_at    timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS app_org_departments_parent_idx ON app_org_departments(parent_id, sort_order);

        CREATE TABLE IF NOT EXISTS app_org_directory (
          email                 text PRIMARY KEY REFERENCES app_users(email) ON DELETE CASCADE,
          dept_id               uuid REFERENCES app_org_departments(id) ON DELETE SET NULL,
          manager_email         text REFERENCES app_users(email) ON DELETE SET NULL,
          report_chain          text NOT NULL DEFAULT '',
          real_name             text NOT NULL DEFAULT '',
          flower_name           text NOT NULL DEFAULT '',
          avatar_url            text NOT NULL DEFAULT '',
          job_title             text NOT NULL DEFAULT '',
          ding_user_id          text UNIQUE,
          ding_union_id         text,
          dingtalk_id           text,
          ding_manager_user_id  text,
          sync_source           text NOT NULL DEFAULT 'manual' CHECK (sync_source IN ('manual', 'dingtalk')),
          review_status         text NOT NULL DEFAULT 'approved' CHECK (review_status IN ('approved', 'pending_review')),
          whitelist_exempt      boolean NOT NULL DEFAULT false,
          version               integer NOT NULL DEFAULT 0,
          last_synced_at        timestamptz,
          created_at            timestamptz NOT NULL DEFAULT now(),
          updated_at            timestamptz NOT NULL DEFAULT now(),
          CHECK (manager_email IS NULL OR manager_email <> email)
        );
        CREATE INDEX IF NOT EXISTS app_org_directory_dept_idx ON app_org_directory(dept_id);
        CREATE INDEX IF NOT EXISTS app_org_directory_manager_idx ON app_org_directory(manager_email);
        CREATE INDEX IF NOT EXISTS app_org_directory_chain_idx ON app_org_directory(report_chain);
        CREATE INDEX IF NOT EXISTS app_org_directory_review_idx ON app_org_directory(review_status) WHERE review_status = 'pending_review';

        CREATE TABLE IF NOT EXISTS app_rbac_roles (
          id              uuid PRIMARY KEY,
          role_key        text UNIQUE NOT NULL,
          role_name       text NOT NULL,
          data_scope      text NOT NULL DEFAULT 'self' CHECK (data_scope IN ('all', 'dept_and_sub', 'self_and_sub', 'self')),
          admin_menus     jsonb NOT NULL DEFAULT '[]'::jsonb,
          feature_mode    text NOT NULL DEFAULT 'default' CHECK (feature_mode IN ('default', 'custom')),
          feature_allowed jsonb NOT NULL DEFAULT '[]'::jsonb,
          is_builtin      boolean NOT NULL DEFAULT false,
          sort_order      integer NOT NULL DEFAULT 50,
          status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
          remark          text NOT NULL DEFAULT '',
          version         integer NOT NULL DEFAULT 0,
          created_at      timestamptz NOT NULL DEFAULT now(),
          updated_at      timestamptz NOT NULL DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS app_rbac_user_roles (
          email       text NOT NULL REFERENCES app_users(email) ON DELETE CASCADE,
          role_id     uuid NOT NULL REFERENCES app_rbac_roles(id) ON DELETE RESTRICT,
          assigned_by text NOT NULL DEFAULT 'system',
          created_at  timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (email, role_id)
        );
        CREATE INDEX IF NOT EXISTS app_rbac_user_roles_role_idx ON app_rbac_user_roles(role_id);

        CREATE TABLE IF NOT EXISTS app_rbac_visibility_policy (
          email                text PRIMARY KEY REFERENCES app_users(email) ON DELETE CASCADE,
          data_mode            text NOT NULL DEFAULT 'INHERIT' CHECK (data_mode IN ('INHERIT', 'ASSIGNED_ONLY')),
          admin_menu_mode      text NOT NULL DEFAULT 'INHERIT' CHECK (admin_menu_mode IN ('INHERIT', 'ASSIGNED_ONLY')),
          assigned_admin_menus jsonb NOT NULL DEFAULT '[]'::jsonb,
          feature_mode         text NOT NULL DEFAULT 'INHERIT' CHECK (feature_mode IN ('INHERIT', 'ASSIGNED_ONLY')),
          assigned_features    jsonb NOT NULL DEFAULT '[]'::jsonb,
          assigned_by          text,
          remark               text NOT NULL DEFAULT '',
          version              integer NOT NULL DEFAULT 0,
          created_at           timestamptz NOT NULL DEFAULT now(),
          updated_at           timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS app_rbac_visibility_assigned_by_idx ON app_rbac_visibility_policy(assigned_by);

        CREATE TABLE IF NOT EXISTS app_rbac_data_scopes (
          id             uuid PRIMARY KEY,
          email          text NOT NULL REFERENCES app_users(email) ON DELETE CASCADE,
          scope_type     text NOT NULL CHECK (scope_type IN ('DEPT', 'USER')),
          target_id      text NOT NULL,
          role_in_scope  text NOT NULL DEFAULT '协作可见',
          effective_from date,
          effective_to   date,
          granted_by     text NOT NULL DEFAULT 'system',
          created_at     timestamptz NOT NULL DEFAULT now(),
          CHECK (effective_from IS NULL OR effective_to IS NULL OR effective_to >= effective_from)
        );
        CREATE INDEX IF NOT EXISTS app_rbac_data_scopes_email_idx ON app_rbac_data_scopes(email);
        CREATE UNIQUE INDEX IF NOT EXISTS app_rbac_data_scopes_uniq ON app_rbac_data_scopes(email, scope_type, target_id);

        CREATE TABLE IF NOT EXISTS app_dingtalk_sync_runs (
          id             uuid PRIMARY KEY,
          mode           text NOT NULL CHECK (mode IN ('preview', 'apply')),
          trigger_source text NOT NULL CHECK (trigger_source IN ('manual', 'scheduled')),
          actor          text NOT NULL,
          status         text NOT NULL CHECK (status IN ('running', 'success', 'failed')),
          stage          text NOT NULL DEFAULT 'INIT',
          stage_label    text NOT NULL DEFAULT '正在初始化...',
          percent        integer NOT NULL DEFAULT 0,
          summary        jsonb,
          preview_diff   jsonb,
          error          text,
          started_at     timestamptz NOT NULL DEFAULT now(),
          finished_at    timestamptz
        );
        CREATE INDEX IF NOT EXISTS app_dingtalk_sync_runs_started_idx ON app_dingtalk_sync_runs(started_at DESC);

        CREATE TABLE IF NOT EXISTS app_rbac_audit_log (
          id           uuid PRIMARY KEY,
          actor        text NOT NULL,
          target_type  text NOT NULL,
          target_id    text NOT NULL,
          action       text NOT NULL,
          reason       text NOT NULL DEFAULT '',
          fingerprint  text NOT NULL DEFAULT '',
          before_state jsonb,
          after_state  jsonb,
          created_at   timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS app_rbac_audit_log_created_idx ON app_rbac_audit_log(created_at DESC);
        CREATE INDEX IF NOT EXISTS app_rbac_audit_log_target_idx ON app_rbac_audit_log(target_type, target_id, created_at DESC);
      `);

      // Idempotently seed the 6 builtin role templates (matches Naumi middle-platform roles)
      for (const role of BUILTIN_ROLE_SEEDS) {
        await pool.query(
          `INSERT INTO app_rbac_roles(id, role_key, role_name, data_scope, admin_menus, feature_mode, feature_allowed, is_builtin, sort_order, remark)
           VALUES($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb, true, $8, $9)
           ON CONFLICT (role_key) DO NOTHING`,
          [
            randomUUID(),
            role.roleKey,
            role.roleName,
            role.dataScope,
            JSON.stringify(role.adminMenus),
            role.featureMode,
            JSON.stringify(role.featureAllowed),
            role.sortOrder,
            role.remark,
          ],
        );
      }

      // Protect built-in system accounts from DingTalk offboarding if present
      await pool.query(`
        INSERT INTO app_org_directory(email, real_name, flower_name, sync_source, review_status, whitelist_exempt)
        SELECT email, name, name, 'manual', 'approved', true
        FROM app_users
        WHERE email IN ('admin@admin.com', 'operator@naumi.local') OR role = 'admin'
        ON CONFLICT (email) DO UPDATE SET whitelist_exempt = true
      `);
    })().catch((err) => {
      state.pending = null;
      throw err;
    });
  }
  await state.pending;
}
