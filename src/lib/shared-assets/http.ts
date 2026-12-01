import "server-only";
import { z } from "zod";
import {
  authorizeCollaborationRequest,
  collaborationFailure,
} from "../enterprise/collaboration-access";
import { teamJson, PRIVATE_HEADERS } from "../teams/access";
import { readBoundedBody } from "../collaboration/private-storage";
import {
  library,
  saveCollection,
  publishAsset,
  getAsset,
  changeAsset,
  favoriteAsset,
  assetMedia,
  adoptAssets,
  assetUpdates,
} from "./service";
import { MAX_ASSET_BYTES } from "./media";
export async function sharedAssetHttp(
  request: Request,
  action: string,
  id?: string,
) {
  try {
    const actor = await authorizeCollaborationRequest(request);
    if (actor instanceof Response) return actor;
    const url = new URL(request.url),
      enterprise = z
        .string()
        .uuid()
        .parse(url.searchParams.get("enterpriseId"));
    if (id) z.string().uuid().parse(id);
    const json = async () =>
      JSON.parse(
        Buffer.from(await readBoundedBody(request, 65536)).toString("utf8"),
      );
    if (action === "updates") {
      const project = z
        .string()
        .regex(/^tree:[a-zA-Z0-9_.:-]+$/)
        .max(240)
        .parse(url.searchParams.get("projectKey"));
      return teamJson(await assetUpdates(actor.email, enterprise, project));
    }
    if (action === "library")
      return teamJson(await library(actor.email, enterprise, url.searchParams));
    if (action === "collection")
      return teamJson(
        await saveCollection(actor.email, enterprise, await json(), id),
      );
    if (action === "adopt")
      return teamJson(await adoptAssets(actor.email, enterprise, await json()));
    if (action === "publish") {
      if (
        request.headers.get("content-type")?.startsWith("multipart/form-data")
      ) {
        const raw = await readBoundedBody(request, MAX_ASSET_BYTES + 65536),
          form = await new Request(request.url, {
            method: "POST",
            headers: { "content-type": request.headers.get("content-type")! },
            body: new Uint8Array(raw),
          }).formData();
        const data = JSON.parse(String(form.get("data"))),
          file = form.get("file");
        return teamJson(
          await publishAsset(
            actor.email,
            enterprise,
            data,
            file instanceof Blob
              ? new Uint8Array(await file.arrayBuffer())
              : undefined,
          ),
        );
      }
      return teamJson(
        await publishAsset(actor.email, enterprise, await json()),
      );
    }
    if (action === "media") {
      const version = z
          .string()
          .uuid()
          .parse(url.searchParams.get("versionId")),
        preview = url.searchParams.get("variant") !== "original",
        result = await assetMedia(
          actor.email,
          enterprise,
          id!,
          version,
          preview,
        );
      return new Response(new Uint8Array(result.bytes), {
        headers: {
          ...PRIVATE_HEADERS,
          "content-type": result.mime,
          "content-length": String(result.bytes.length),
          "x-content-type-options": "nosniff",
          "content-disposition": preview
            ? "inline"
            : `attachment; filename="asset.${result.mime === "image/jpeg" ? "jpg" : result.mime.slice(6)}"`,
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    }
    if (action === "asset" && request.method === "GET")
      return teamJson(
        await getAsset(
          actor.email,
          enterprise,
          id!,
          url.searchParams.has("versionId")
            ? z.string().uuid().parse(url.searchParams.get("versionId"))
            : undefined,
        ),
      );
    if (action === "asset")
      return teamJson(
        await changeAsset(actor.email, enterprise, id!, await json()),
      );
    if (action === "favorite") {
      const input = z
        .object({ enabled: z.boolean() })
        .strict()
        .parse(await json());
      return teamJson(
        await favoriteAsset(actor.email, enterprise, id!, input.enabled),
      );
    }
    return teamJson({ error: "接口不存在" }, 404);
  } catch (error) {
    return collaborationFailure(error);
  }
}
