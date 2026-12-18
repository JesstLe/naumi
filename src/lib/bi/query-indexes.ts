/** Additive, concurrently built indexes. Never run from request/schema startup or a DB transaction. */
export const ADMIN_QUERY_INDEXES = [
  {name:"app_bi_jobs_effective_status_window",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_bi_jobs_effective_status_window ON app_image_jobs((COALESCE(snapshot#>>'{result,status}',snapshot->>'status','unknown')),created_at DESC,id,email)`},
  {name:"app_bi_calls_operation_email",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_bi_calls_operation_email ON app_bi_model_calls(operation_id,email)`},
  {name:"app_bi_jobs_failed_window",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_bi_jobs_failed_window ON app_image_jobs(created_at,email) WHERE snapshot->>'status' IN ('error','failed')`},
  {name:"app_bi_jobs_review_window",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_bi_jobs_review_window ON app_image_jobs(created_at,email) WHERE snapshot->>'status'='needs_attention' OR snapshot->>'stage' IN ('checking','reviewing') OR snapshot->>'error' LIKE '%核查%'`},
  {name:"app_bi_jobs_status_window",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_bi_jobs_status_window ON app_image_jobs((COALESCE(snapshot->>'status','unknown')),created_at DESC,id,email)`},
  {name:"app_bi_jobs_review_list_window",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_bi_jobs_review_list_window ON app_image_jobs(created_at DESC,id,email) WHERE COALESCE(snapshot->>'status','unknown')='review' OR snapshot->>'status'='needs_attention' OR snapshot->>'stage' IN ('checking','reviewing') OR snapshot->>'error' LIKE '%核查%'`},
  // Global time/status indexes for Admin Center overview, BI lists, usage, pending-review & supplier-cost pages.
  {name:"app_admin_artworks_created",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_artworks_created ON app_artworks(created_at DESC,id DESC)`},
  {name:"app_admin_image_jobs_created",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_image_jobs_created ON app_image_jobs(created_at DESC,id DESC)`},
  {name:"app_admin_canvas_tasks_created",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_canvas_tasks_created ON app_canvas_image_tasks(created_at DESC,id DESC)`},
  {name:"app_admin_canvas_tasks_attention",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_canvas_tasks_attention ON app_canvas_image_tasks(updated_at ASC,id ASC) WHERE status='needs_attention'`},
  {name:"app_admin_video_tasks_created",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_video_tasks_created ON app_video_tasks(created_at DESC,id DESC)`},
  {name:"app_admin_video_tasks_attention",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_video_tasks_attention ON app_video_tasks(updated_at ASC,id ASC) WHERE status='needs_attention'`},
  {name:"app_admin_orders_created",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_orders_created ON app_orders(created_at DESC,id DESC)`},
  {name:"app_admin_orders_paid_at",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_orders_paid_at ON app_orders(paid_at DESC,id DESC) WHERE status='paid'`},
  {name:"app_admin_agent_sessions_updated",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_agent_sessions_updated ON app_agent_sessions(updated_at DESC,id DESC)`},
  {name:"app_admin_genchat_sessions_updated",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_genchat_sessions_updated ON app_genchat_sessions(updated_at DESC,id DESC)`},
  {name:"app_admin_supplier_calls_started",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_supplier_calls_started ON app_supplier_calls(started_at DESC,id DESC)`},
  {name:"app_admin_supplier_variable_costs_op",sql:`CREATE INDEX CONCURRENTLY IF NOT EXISTS app_admin_supplier_variable_costs_op ON app_supplier_variable_costs(operation_id)`},
] as const;
