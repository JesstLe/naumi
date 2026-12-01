import { sharedAssetHttp } from "@/lib/shared-assets/http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function PUT(r: Request, c: { params: Promise<{ id: string }> }) {
  return sharedAssetHttp(r, "favorite", (await c.params).id);
}
