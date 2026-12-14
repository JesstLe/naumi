import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { NextRequest, NextResponse } from 'next/server';
import * as navigation from '../src/lib/site-control/enterprise-navigation';
import ts from 'typescript';

const compiled = ts.transpileModule(readFileSync('src/middleware.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
let dedicated = true, authenticated = true;
const dependencies: Record<string, unknown> = {
  'next/server': { NextResponse },
  '@/lib/site-control/identity': { enterpriseSiteIdentity: () => dedicated },
  '@/lib/site-control/enterprise-navigation': navigation,
  '@/lib/admin-auth': { resolveUserEmail: () => authenticated ? 'test@example.invalid' : null },
  '@/lib/feature-access/catalog': { requestRequirement: () => null },
  '@/lib/feature-access/server': { ACCESS_HEADERS: { 'Cache-Control': 'no-store' } },
  '@/lib/release-runtime/client-renderer': { rendererReadExpired: () => false },
};
const handler = {} as { middleware: (req: NextRequest) => Promise<Response> };
new Function('exports','require',compiled)(handler,(id:string)=>dependencies[id] ?? {});
const origin = 'https://company.test';
const visit = (path:string) => handler.middleware(new NextRequest(origin + path));
async function main() {
  for (const path of ['/enterprise','/enterprise/workflow','/enterprise/workspace']) {
    for (const query of ['?view=identity','?view=rules&redirect=https://other.invalid']) {
      const response = await visit(path+query);
      assert.equal(response.status,307);
      assert.equal(response.headers.get('location'),origin+'/admin'+(query==='?view=identity'?query:''));
      assert.equal(response.headers.get('x-middleware-rewrite'),null);
    }
  }
  assert.equal((await visit('/admin?view=identity')).headers.get('x-middleware-next'),'1');
  authenticated = false;
  const login = new URL((await visit('/admin?view=identity')).headers.get('location')!);
  assert.equal(login.pathname,'/sign-in');
  assert.equal(login.searchParams.get('redirect'),'/admin?view=identity');
  assert.equal((await visit('/api/enterprise/identity/projection')).headers.get('x-middleware-next'),'1');
  dedicated = false;
  assert.equal((await visit('/enterprise?view=identity')).headers.get('x-middleware-next'),'1');
  assert.equal((await visit('/enterprise/workflow')).headers.get('location'),origin+'/enterprise');
  for (const path of ['design/enterprise-demo/preview.html','src/app/enterprise/workflow/route.ts','src/app/enterprise/workspace/route.ts','src/app/api/enterprise/workflow/route.ts']) {
    assert.equal(existsSync(path),false,path);
  }
  for (const path of ['src/components/app-rail.tsx','src/components/enterprise/enterprise-console.tsx','src/components/admin/site-policy-editor.tsx','next.config.mjs']) {
    assert.doesNotMatch(readFileSync(path,'utf8'),/协作交付|协作工作台|enterprise-demo|\/enterprise\/workflow/);
  }
  console.log('ENTERPRISE_DELIVERY_RETIRED=PASS');
}
void main();
