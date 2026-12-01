import { z } from "zod";
import { GROUPS } from "../enterprise/identity/contracts";
export const operationId = z.string().uuid();
export const recipeSchema = z
  .object({
    prompt: z.string().trim().min(1).max(12000),
    ratio: z.string().max(30).optional(),
    resolution: z.string().max(30).optional(),
  })
  .strict();
const title = z.string().trim().min(1).max(100),
  tags = z.array(z.string().trim().min(1).max(30)).max(20);
export const collectionSchema = z
  .object({
    operationId,
    name: title,
    groups: z.array(z.enum(GROUPS)).max(20).default([]),
    managers: z.array(z.string().min(1).max(254)).max(30).default([]),
  })
  .strict();
export const collectionChangeSchema = collectionSchema.extend({
  expectedVersion: z.number().int().positive(),
});
export const publishSchema = z
  .object({
    operationId,
    collectionId: z.string().uuid(),
    title,
    tags: tags.default([]),
    assetId: z.string().uuid().optional(),
    expectedVersion: z.number().int().positive().optional(),
    sourceId: z.string().min(1).max(160).optional(),
    includeRecipe: z.boolean().default(false),
    recipe: recipeSchema.optional(),
  })
  .strict();
export const adoptSchema = z
  .object({
    operationId,
    versions: z
      .array(z.string().uuid())
      .min(1)
      .max(24)
      .refine((v) => new Set(v).size === v.length),
    projectKey: z
      .string()
      .regex(/^tree:[a-zA-Z0-9_.:-]+$/)
      .max(240)
      .optional(),
    x: z.number().finite().min(-1e7).max(1e7).default(100),
    y: z.number().finite().min(-1e7).max(1e7).default(100),
    update: z
      .object({
        nodeId: z.string().min(1).max(160),
        expectedImage: z.string().min(1).max(2000),
        expectedRevision: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((v) => !v.update || (v.versions.length === 1 && !!v.projectKey));
export const assetChangeSchema = z
  .object({
    operationId,
    expectedVersion: z.number().int().positive(),
    action: z.enum(["archive", "restore", "metadata"]),
    title: title.optional(),
    tags: tags.optional(),
  })
  .strict();
export type AssetRecipe = z.infer<typeof recipeSchema>;
export type SharedCollection = {
  id: string;
  name: string;
  groups: string[];
  managers: string[];
  version: number;
  canManage: boolean;
};
export type SharedAsset = {
  id: string;
  collectionId: string;
  title: string;
  tags: string[];
  status: "active" | "archived";
  version: number;
  versionId: string;
  revision: number;
  kind: "image" | "recipe";
  width: number | null;
  height: number | null;
  bytes: number;
  creator: string;
  createdAt: string;
  favorite: boolean;
  canManage: boolean;
  recipe: AssetRecipe | null;
  previewUrl: string | null;
  downloadUrl: string | null;
  versions?: { id: string; revision: number; createdAt: string }[];
};
export type LibrarySnapshot = {
  collections: SharedCollection[];
  items: SharedAsset[];
  total: number;
  page: number;
  groups: { id: string; name: string }[];
  owner: boolean;
};
export type AdoptionReceipt =
  import("../canvas/asset-copy-contract").AssetCopyReceipt;
export type SharedAssetUpdate = {
  nodeId: string;
  assetId: string;
  versionId: string;
  latestVersionId: string;
  title: string;
  expectedImage: string;
  expectedRevision: number;
};
export class SharedAssetError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 409,
  ) {
    super(message);
  }
}
