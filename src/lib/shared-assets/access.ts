import "server-only";
import type { PoolClient } from "pg";
import {
  withCollaborationScope,
  type CollaborationScope,
} from "../enterprise/collaboration-access";
import { ensureSharedAssetSchema } from "./schema";
import { SharedAssetError } from "./contracts";
export type AssetScope = CollaborationScope & {
  group: string | null;
  subjectId: string | null;
};
export async function withAssetScope<T>(
  email: string,
  enterprise: string,
  run: (tx: PoolClient, scope: AssetScope) => Promise<T>,
  directory = false,
) {
  await ensureSharedAssetSchema();
  return withCollaborationScope(
    email,
    enterprise,
    async (tx, scope) => {
      const subject = (
        await tx.query(
          "SELECT subject_id FROM app_identity_subjects WHERE account_email=$1 FOR SHARE",
          [scope.actorId],
        )
      ).rows[0];
      const organization = subject
        ? (
            await tx.query(
              "SELECT organization FROM app_identity_organizations WHERE enterprise_id=$1 AND subject_id=$2 FOR SHARE",
              [scope.enterpriseId, subject.subject_id],
            )
          ).rows[0]
        : null;
      return run(tx, {
        ...scope,
        group: organization?.organization?.homeGroup || null,
        subjectId: subject?.subject_id || null,
      });
    },
    { directory },
  );
}
export type CollectionRow = {
  id: string;
  enterprise_id: string;
  groups: string[];
  managers: string[];
  creator: string;
  name: string;
  version: number;
};
export const managesCollection = (scope: AssetScope, row: CollectionRow) =>
  scope.actorId === scope.ownerId ||
  row.creator === scope.actorId ||
  row.managers.includes(scope.actorId);
export const readsCollection = (scope: AssetScope, row: CollectionRow) =>
  row.enterprise_id === scope.enterpriseId &&
  (scope.actorId === scope.ownerId ||
    row.managers.includes(scope.actorId) ||
    row.groups.length === 0 ||
    (!!scope.group && row.groups.includes(scope.group)));
export async function collectionTx(
  tx: PoolClient,
  scope: AssetScope,
  id: string,
  manage = false,
) {
  const row = (
    await tx.query(
      "SELECT * FROM app_shared_collections WHERE enterprise_id=$1 AND id=$2 FOR SHARE",
      [scope.enterpriseId, id],
    )
  ).rows[0] as CollectionRow | undefined;
  if (!row || !readsCollection(scope, row))
    throw new SharedAssetError(
      "ASSET_NOT_FOUND",
      "素材集不存在或无权访问",
      404,
    );
  if (manage && !managesCollection(scope, row))
    throw new SharedAssetError(
      "ASSET_MANAGEMENT_REQUIRED",
      "没有此素材集的管理权限",
      403,
    );
  return row;
}
