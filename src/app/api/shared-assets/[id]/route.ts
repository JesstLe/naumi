import { sharedAssetHttp } from "@/lib/shared-assets/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(r: Request, c: { params: Promise<{ id: string }> }) {
  return sharedAssetHttp(r, "asset", (await c.params).id);
}
export async function PATCH(
  r: Request,
  c: { params: Promise<{ id: string }> },
) {
  return sharedAssetHttp(r, "asset", (await c.params).id);
}
