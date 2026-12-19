import { NextResponse } from "next/server";
import { authenticatedEmail } from "@/lib/request-auth";
import { dbEnabled } from "@/platform/db/pool";
import { checkRateLimit } from "@/lib/rate-limit-http";
import { TeamError } from "@/lib/teams/errors";
import { withCreationReceiptRoute, withCreationRoute } from "@/lib/saas/creation-context";
import { withCreationOperation } from "@/lib/saas/creation-writer";
import {
  createOperationWorkflow,
  operationWorkflowCreateRequest,
  readOperationWorkflowReceipt,
} from "@/lib/canvas/operation-workflow-create";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handleGet(request: Request) {
  const email = await authenticatedEmail(request);
  if (!email) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  if (!dbEnabled) return NextResponse.json({ error: "未启用持久化存储" }, { status: 503 });
  const operationId = new URL(request.url).searchParams.get("operationId") || "";
  if (!operationWorkflowCreateRequest.shape.operationId.safeParse(operationId).success) {
    return NextResponse.json({ error: "操作编号无效" }, { status: 400 });
  }
  try {
    const receipt = await readOperationWorkflowReceipt(email, operationId);
    if (!receipt) return NextResponse.json({ error: "尚无工作流回执" }, { status: 404 });
    return NextResponse.json({ ok: true, result: receipt });
  } catch (error) {
    if (error instanceof TeamError) throw error;
    const message =
      error instanceof Error && /工作流|删除|编号/.test(error.message)
        ? error.message
        : "工作流创建结果待核实，请重试";
    return NextResponse.json({ error: message }, { status: 409 });
  }
}

async function handlePost(request: Request) {
  const email = await authenticatedEmail(request);
  if (!email) return NextResponse.json({ error: "请先登录" }, { status: 401 });
  if (!dbEnabled) return NextResponse.json({ error: "未启用持久化存储" }, { status: 503 });
  const rateLimit = await checkRateLimit(`operation-workflow:${email}`, 20, 60_000);
  if (rateLimit instanceof Response) return rateLimit;
  if (!rateLimit) return NextResponse.json({ error: "创建过于频繁，请稍后重试" }, { status: 429 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "请求格式不正确" }, { status: 400 });
  }
  const parsed = operationWorkflowCreateRequest.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "工作流参数不正确" }, { status: 400 });
  }

  try {
    const result = await withCreationOperation(
      "workflow-import",
      parsed.data.operationId,
      email,
      { parameters: { mode: "preset", presetId: parsed.data.presetId } },
      () => createOperationWorkflow(email, parsed.data),
      (created) => ({
        artworkIds: created.artworks.map((node) => node.id),
        text: created.textNodes.map((node) => node.content).join("\n"),
      })
    );
    return NextResponse.json({ ok: true, result });
  } catch (error) {
    if (error instanceof TeamError) throw error;
    const message =
      error instanceof Error && /工作流|编号|初始图片|预设|权限|企业/.test(error.message)
        ? error.message
        : "预设工作流创建失败，请重试";
    return NextResponse.json({ error: message }, { status: 409 });
  }
}

export function GET(request: Request) {
  return withCreationReceiptRoute(request, () => handleGet(request));
}

export function POST(request: Request) {
  return withCreationRoute(request, () => handlePost(request));
}
