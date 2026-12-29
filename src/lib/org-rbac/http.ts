import "server-only";
import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { OrgRbacError } from "./schema";

export const ORG_PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie, Authorization",
  "X-Content-Type-Options": "nosniff",
};

export function orgJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: ORG_PRIVATE_HEADERS });
}

export function orgFailure(error: unknown, fallback = "操作失败，请稍后重试") {
  if (error instanceof OrgRbacError) {
    return orgJson({ error: error.message, code: error.code }, error.status);
  }
  if (error instanceof ZodError) {
    const first = error.issues[0];
    return orgJson({ error: first?.message || "请求参数无效", code: "VALIDATION_ERROR" }, 400);
  }
  return orgJson({ error: error instanceof Error && error.message ? fallback : fallback, code: "INTERNAL_ERROR" }, 500);
}
