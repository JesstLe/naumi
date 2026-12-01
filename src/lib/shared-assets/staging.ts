import "server-only";
import { getPool } from "@/platform/db/pool";
import { deleteImageByUrl, storageKeyFromManagedUrl } from "../storage";
import { ensureSharedAssetSchema } from "./schema";

/** An expired attempt is fenced in the DB before byte deletion. Committed receipts
 * and catalogued objects are never compensation candidates, including lost ACKs. */
export async function sweepSharedAssetStages(limit = 2) {
  await ensureSharedAssetSchema();
  const pool = getPool(),
    rows = (
      await pool.query(
        `SELECT enterprise_id,actor,operation_id FROM app_shared_asset_operations
  WHERE state IN ('staging','cleanup_pending','cleaned') AND expires_at<now()
  AND (state<>'cleaned' OR created_at>now()-interval '7 days') ORDER BY expires_at LIMIT $1`,
        [Math.max(1, Math.min(20, limit))],
      )
    ).rows;
  let cleaned = 0;
  for (const identity of rows) {
    const tx = await pool.connect();
    let keys: string[] = [];
    let eligible = false;
    const values = [
      identity.enterprise_id,
      identity.actor,
      identity.operation_id,
    ];
    try {
      await tx.query("BEGIN");
      const row = (
        await tx.query(
          "SELECT * FROM app_shared_asset_operations WHERE enterprise_id=$1 AND actor=$2 AND operation_id=$3 FOR UPDATE",
          values,
        )
      ).rows[0];
      if (
        row &&
        row.state !== "committed" &&
        new Date(row.expires_at).getTime() < Date.now()
      ) {
        keys = row.object_keys;
        const prefix = row.result?.prefix;
        if (
          keys.some(
            (key) =>
              !prefix ||
              !key.startsWith(prefix + "/") ||
              !storageKeyFromManagedUrl("/media/" + key),
          ) ||
          (prefix &&
            !prefix.startsWith(
              "enterprise-assets/" + identity.enterprise_id + "/",
            ) &&
            !prefix.startsWith(
              "shared-asset-copies/" + identity.enterprise_id + "/",
            ))
        )
          throw Error("SHARED_ASSET_CLEANUP_IDENTITY");
        const bound = (
          await tx.query(
            `SELECT 1 FROM app_media_assets WHERE key=ANY($1::text[])
     UNION ALL SELECT 1 FROM app_shared_asset_versions WHERE media->>'key'=ANY($1::text[]) OR media->>'previewKey'=ANY($1::text[]) LIMIT 1`,
            [keys],
          )
        ).rowCount;
        if (!bound) {
          await tx.query(
            "UPDATE app_shared_asset_operations SET state='cleanup_pending' WHERE enterprise_id=$1 AND actor=$2 AND operation_id=$3",
            values,
          );
          eligible = true;
        }
      }
      await tx.query("COMMIT");
    } catch (e) {
      await tx.query("ROLLBACK");
      throw e;
    } finally {
      tx.release();
    }
    if (!eligible) continue;
    for (const key of keys) await deleteImageByUrl("/media/" + key);
    // Recheck tombstones during the following week as well: a delayed storage write
    // cannot publish after expiry and does not turn into a permanently lost orphan.
    await pool.query(
      "UPDATE app_shared_asset_operations SET state='cleaned',expires_at=now()+interval '1 day' WHERE enterprise_id=$1 AND actor=$2 AND operation_id=$3 AND state='cleanup_pending'",
      values,
    );
    cleaned++;
  }
  return cleaned;
}
