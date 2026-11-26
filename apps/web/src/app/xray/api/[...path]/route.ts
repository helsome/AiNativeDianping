import { handleWebApi } from '../../../../lib/server-api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ path: string[] }> };
export async function GET(request: Request, context: RouteContext) {
  return handleWebApi(request, (await context.params).path);
}
export async function POST(request: Request, context: RouteContext) {
  return handleWebApi(request, (await context.params).path);
}
