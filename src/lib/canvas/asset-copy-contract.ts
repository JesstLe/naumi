import type { CanvasImageAttachment } from "./image-versions";

/** Canvas owns its insertion/update result. Callers supply already-authorized,
 * private managed media, never supplier, billing or task identities. */
export type AssetCopyRecipe = {
  prompt: string;
  ratio?: string;
  resolution?: string;
};
export type AssetCopyReceipt = {
  projectKey: string;
  artworkIds: string[];
  textIds: string[];
  sources: { assetId: string; versionId: string; nodeId: string }[];
  update?: CanvasImageAttachment;
};
export class CanvasAssetCopyError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 409,
  ) {
    super(message);
  }
}
