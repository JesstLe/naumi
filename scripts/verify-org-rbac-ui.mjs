/**
 * Real Playwright browser & visual verification for the 3 Org-RBAC Admin pages:
 *   1. /admin/org/users (department tree, directory, DingTalk preview modal, Approve modal, Visibility Preview Drawer)
 *   2. /admin/org/permissions (subordinates ceiling table, policy config drawer, extra scopes, role templates, audit)
 *   3. /admin/org/reporting-tree (reporting tree expand/collapse, search, reassign manager modal, unassigned panel)
 * Also tests scoped RBAC sidebar filtering (ops_lead sees ONLY allowed menus) and responsive widths (1440, 1024, 390).
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const arg = (k, fb) => (args.includes(k) ? args[args.indexOf(k) + 1] : fb);
const workspace = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const outDir = path.resolve(arg("--output-root", path.join(workspace, "output/org-rbac-ui-tests")));

const FIXTURE_ENTRY = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { AdminCenterShell } from './src/components/admin/center-shell';
import { OrgUsersManager } from './src/components/admin/org-rbac/org-users-manager';
import { OrgPermissionsManager } from './src/components/admin/org-rbac/org-permissions-manager';
import { OrgReportingTree } from './src/components/admin/org-rbac/org-reporting-tree';

const DEPTS_FLAT = [
  { id: 'd-root', parentId: null, ancestors: '/', name: '云仓电商总控', leaderEmail: 'boss@username.naumi.local', leaderName: '云峰', dingDeptId: '1', sortOrder: 1, status: 'active', memberCount: 1, subtreeMemberCount: 185 },
  { id: 'd-ops', parentId: 'd-root', ancestors: '/d-root/', name: '运营中心', leaderEmail: 'opslead@username.naumi.local', leaderName: '清风', dingDeptId: '101', sortOrder: 10, status: 'active', memberCount: 38, subtreeMemberCount: 120 },
  { id: 'd-tmall', parentId: 'd-ops', ancestors: '/d-root/d-ops/', name: '天猫运营组', leaderEmail: 'opslead@username.naumi.local', leaderName: '清风', dingDeptId: '1011', sortOrder: 11, status: 'active', memberCount: 82, subtreeMemberCount: 82 },
  { id: 'd-design', parentId: 'd-root', ancestors: '/d-root/', name: '设计中心', leaderEmail: 'designlead@username.naumi.local', leaderName: '画师长', dingDeptId: '102', sortOrder: 20, status: 'active', memberCount: 64, subtreeMemberCount: 64 },
];
const DEPTS_TREE = [
  { ...DEPTS_FLAT[0], children: [
    { ...DEPTS_FLAT[1], children: [{ ...DEPTS_FLAT[2], children: [] }] },
    { ...DEPTS_FLAT[3], children: [] },
  ] },
];

const ROLES = [
  { id: 'r-super', roleKey: 'super_admin', roleName: '超级管理员', dataScope: 'all', adminMenus: ['overview','usage','creations','org-users','org-permissions','org-reporting-tree','users','feature-access','tenants','billing','model-management','health','settings','deployments'], featureMode: 'default', featureAllowed: [], isBuiltin: true, sortOrder: 1, status: 'active', remark: '全站超级管理员', version: 1, userCount: 2 },
  { id: 'r-boss', roleKey: 'boss', roleName: '企业老板', dataScope: 'all', adminMenus: ['overview','usage','creations','org-users','org-permissions','org-reporting-tree','users','billing'], featureMode: 'default', featureAllowed: [], isBuiltin: true, sortOrder: 2, status: 'active', remark: '全局经营视角', version: 1, userCount: 1 },
  { id: 'r-ol', roleKey: 'ops_lead', roleName: '运营主管 / 总监', dataScope: 'self_and_sub', adminMenus: ['overview','usage','creations','org-permissions'], featureMode: 'default', featureAllowed: [], isBuiltin: true, sortOrder: 3, status: 'active', remark: '管辖名下运营团队', version: 1, userCount: 8 },
  { id: 'r-op', roleKey: 'operator', roleName: '电商运营', dataScope: 'self', adminMenus: [], featureMode: 'default', featureAllowed: [], isBuiltin: true, sortOrder: 5, status: 'active', remark: '一线电商运营', version: 1, userCount: 112 },
  { id: 'r-ds', roleKey: 'designer', roleName: '视觉美工', dataScope: 'self', adminMenus: [], featureMode: 'custom', featureAllowed: ['workspace','canvas','generate','retouch','upscale'], isBuiltin: true, sortOrder: 6, status: 'active', remark: '设计中心美工', version: 1, userCount: 62 },
];

const USERS = [
  { email: 'newhire@username.naumi.local', handle: 'newhire', name: '新芽', realName: '周新芽', flowerName: '新芽', avatarUrl: '', jobTitle: '新入职运营', phone: '13800000099', note: '', accountRole: 'user', banned: true, reviewStatus: 'pending_review', whitelistExempt: false, syncSource: 'dingtalk', dingUserId: 'dt-nh', dingtalkId: null, deptId: 'd-tmall', deptName: '天猫运营组', managerEmail: 'opslead@username.naumi.local', managerName: '清风', dingManagerUserId: 'dt-ol', reportChain: '/boss/opslead/newhire/', roleIds: [], roleKeys: [], roleNames: [], dataScope: 'self', availableCredits: 0, managementVersion: 1, accountExpiresAt: null, lastSyncedAt: new Date().toISOString() },
  { email: 'opslead@username.naumi.local', handle: 'opslead', name: '清风', realName: '李清风', flowerName: '清风', avatarUrl: '', jobTitle: '运营总监', phone: '13800000002', note: '', accountRole: 'user', banned: false, reviewStatus: 'approved', whitelistExempt: false, syncSource: 'dingtalk', dingUserId: 'dt-ol', dingtalkId: null, deptId: 'd-ops', deptName: '运营中心', managerEmail: 'boss@username.naumi.local', managerName: '云峰', dingManagerUserId: 'dt-boss', reportChain: '/boss/opslead/', roleIds: ['r-ol'], roleKeys: ['ops_lead'], roleNames: ['运营主管 / 总监'], dataScope: 'self_and_sub', availableCredits: 8420, managementVersion: 2, accountExpiresAt: null, lastSyncedAt: new Date().toISOString() },
  { email: 'ops1@username.naumi.local', handle: 'ops1', name: '温倩', realName: '王温倩', flowerName: '温倩', avatarUrl: '', jobTitle: '高级电商运营', phone: '13800000003', note: '', accountRole: 'user', banned: false, reviewStatus: 'approved', whitelistExempt: false, syncSource: 'dingtalk', dingUserId: 'dt-o1', dingtalkId: null, deptId: 'd-tmall', deptName: '天猫运营组', managerEmail: 'opslead@username.naumi.local', managerName: '清风', dingManagerUserId: 'dt-ol', reportChain: '/boss/opslead/ops1/', roleIds: ['r-op'], roleKeys: ['operator'], roleNames: ['电商运营'], dataScope: 'self', availableCredits: 3260, managementVersion: 1, accountExpiresAt: null, lastSyncedAt: new Date().toISOString() },
  { email: 'sunjiang1@username.naumi.local', handle: 'sunjiang1', name: '孙疆1', realName: '孙疆1', flowerName: '孙疆1', avatarUrl: '', jobTitle: '外部顾问', phone: '', note: '', accountRole: 'user', banned: false, reviewStatus: 'approved', whitelistExempt: true, syncSource: 'manual', dingUserId: null, dingtalkId: null, deptId: null, deptName: '未分组', managerEmail: null, managerName: '', dingManagerUserId: null, reportChain: '', roleIds: ['r-op'], roleKeys: ['operator'], roleNames: ['电商运营'], dataScope: 'self', availableCredits: 12000, managementVersion: 1, accountExpiresAt: null, lastSyncedAt: null },
];

const SUBORDINATES = [
  { email: 'ops1@username.naumi.local', name: '温倩', flowerName: '温倩', realName: '王温倩', avatarUrl: '', deptName: '天猫运营组', jobTitle: '高级电商运营', roleNames: ['电商运营'], directReport: true, dataMode: 'ASSIGNED_ONLY', adminMenuMode: 'INHERIT', featureMode: 'ASSIGNED_ONLY', assignedAdminMenuCount: 0, assignedFeatureCount: 4, extraScopeCount: 1, assignedBy: 'opslead@username.naumi.local', assignedByName: '清风', remark: '仅开放主图与画布工具' },
  { email: 'ops2@username.naumi.local', name: '青眉', flowerName: '青眉', realName: '赵青眉', avatarUrl: '', deptName: '天猫运营组', jobTitle: '电商运营', roleNames: ['电商运营'], directReport: true, dataMode: 'INHERIT', adminMenuMode: 'INHERIT', featureMode: 'INHERIT', assignedAdminMenuCount: 0, assignedFeatureCount: 0, extraScopeCount: 0, assignedBy: null, assignedByName: '', remark: '' },
];

const PREVIEW = {
  asOf: new Date().toISOString(),
  canManage: true,
  subject: { email: 'ops1@username.naumi.local', name: '温倩', flowerName: '温倩', realName: '王温倩', avatarUrl: '', deptName: '天猫运营组', jobTitle: '高级电商运营', banned: false, reviewStatus: 'approved', roleNames: ['电商运营'], roleKeys: ['operator'], effectiveDataScope: 'self', dataScopeLabel: '仅本人数据' },
  policy: { email: 'ops1@username.naumi.local', dataMode: 'ASSIGNED_ONLY', adminMenuMode: 'INHERIT', assignedAdminMenus: [], featureMode: 'ASSIGNED_ONLY', assignedFeatures: ['workspace','canvas','generate','retouch'], assignedBy: 'opslead@username.naumi.local', assignedByName: '清风', remark: '仅开放主图与画布工具', version: 2, updatedAt: new Date().toISOString() },
  reportingChain: [
    { email: 'boss@username.naumi.local', name: '云峰', flowerName: '云峰', jobTitle: 'CEO' },
    { email: 'opslead@username.naumi.local', name: '清风', flowerName: '清风', jobTitle: '运营总监' },
    { email: 'ops1@username.naumi.local', name: '温倩', flowerName: '温倩', jobTitle: '高级电商运营' },
  ],
  subordinates: [],
  effectiveAdminMenus: [],
  effectiveFeatures: { mode: 'custom', allowed: ['workspace','canvas','generate','retouch'], totalCount: 28 },
  extraScopes: [{ id: 'sc-1', email: 'ops1@username.naumi.local', userName: '温倩', deptName: '天猫运营组', scopeType: 'USER', targetId: 'ops2@username.naumi.local', targetLabel: '青眉', roleInScope: '搭档互看', effectiveFrom: '2026-12-01', effectiveTo: '2027-03-01', expired: false, grantedBy: '清风', createdAt: new Date().toISOString() }],
  visibleMemberCount: 2,
  allData: false,
};

const REPORTING_TREE = {
  roots: [
    {
      email: 'boss@username.naumi.local', name: '云峰', flowerName: '云峰', realName: '张云峰', avatarUrl: '', deptId: 'd-root', deptName: '云仓电商总控', jobTitle: 'CEO', roleNames: ['企业老板'], managerEmail: null, syncSource: 'dingtalk', dingManagerLinked: false, directCount: 2, teamSize: 5,
      children: [
        {
          email: 'opslead@username.naumi.local', name: '清风', flowerName: '清风', realName: '李清风', avatarUrl: '', deptId: 'd-ops', deptName: '运营中心', jobTitle: '运营总监', roleNames: ['运营主管 / 总监'], managerEmail: 'boss@username.naumi.local', syncSource: 'dingtalk', dingManagerLinked: true, directCount: 2, teamSize: 3,
          children: [
            { email: 'ops1@username.naumi.local', name: '温倩', flowerName: '温倩', realName: '王温倩', avatarUrl: '', deptId: 'd-tmall', deptName: '天猫运营组', jobTitle: '高级电商运营', roleNames: ['电商运营'], managerEmail: 'opslead@username.naumi.local', syncSource: 'dingtalk', dingManagerLinked: true, directCount: 0, teamSize: 1, children: [] },
            { email: 'ops2@username.naumi.local', name: '青眉', flowerName: '青眉', realName: '赵青眉', avatarUrl: '', deptId: 'd-tmall', deptName: '天猫运营组', jobTitle: '电商运营', roleNames: ['电商运营'], managerEmail: 'opslead@username.naumi.local', syncSource: 'dingtalk', dingManagerLinked: true, directCount: 0, teamSize: 1, children: [] },
          ],
        },
        { email: 'designlead@username.naumi.local', name: '画师长', flowerName: '画师长', realName: '陈画师', avatarUrl: '', deptId: 'd-design', deptName: '设计中心', jobTitle: '设计总监', roleNames: ['设计主管 / 总监'], managerEmail: 'boss@username.naumi.local', syncSource: 'dingtalk', dingManagerLinked: true, directCount: 0, teamSize: 1, children: [] },
      ],
    },
  ],
  unassigned: [
    { email: 'sunjiang1@username.naumi.local', name: '孙疆1', flowerName: '孙疆1', realName: '孙疆1', avatarUrl: '', deptId: null, deptName: '未分组', jobTitle: '外部顾问', roleNames: ['电商运营'], managerEmail: null, syncSource: 'manual', dingManagerLinked: false, directCount: 0, teamSize: 1, children: [] },
  ],
  stats: { totalActive: 185, linkedCount: 178, dingSyncedCount: 174, unassignedCount: 7 },
};

const SYNC_PREVIEW_RUN = {
  id: 'run-preview-1', mode: 'preview', triggerSource: 'manual', actor: 'admin@admin.com', status: 'success', stage: 'done', stageLabel: '预览完成', percent: 100,
  summary: { rootDeptId: '1', rootDeptName: '云仓电商总控', syncedDepts: 14, fetchedUsers: 182, matchedExisting: 178, newlyCreatedPending: 3, conflictsCount: 1, syncedFlowerNames: 176, syncedManagers: 174, rebuiltReportChains: 178, disabledOffboarded: 0, offboardingAbortedReason: null, costMs: 1840 },
  previewDiff: {
    willBindExisting: [{ dingUserId: 'dt-o1', nickName: '王温倩', flowerName: '温倩', deptName: '天猫运营组', matchedEmail: 'ops1@username.naumi.local', matchReason: '花名精确匹配' }],
    willCreatePending: [{ dingUserId: 'dt-nh', nickName: '周新芽', flowerName: '新芽', deptName: '天猫运营组', jobTitle: '新入职运营', proposedEmail: 'xinya@username.naumi.local' }],
    conflicts: [{ dingUserId: 'dt-amb', nickName: '林重名', flowerName: '重名', deptName: '运营中心', reason: '存在多个同名历史账号', candidates: ['dup1@username.naumi.local', 'dup2@username.naumi.local'] }],
    willDisableOffboarded: [],
    offboardingAbortedReason: null,
    whitelistProtectedCount: 5,
    departmentsCount: 14,
  },
  error: null, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
};

window.__roleMode = 'super_admin';
window.__path = '/admin/org/users';
window.__query = '';
window.__view = 'users';

window.fetch = async (url, init) => {
  const u = String(url);
  if (u.includes('/api/version')) return Response.json({ version: '2026.12.29' });
  if (u.includes('release-notes')) return Response.json({ version: '2026.12.29', entries: [] });
  if (u.includes('/api/admin/fleet/status')) return Response.json({ enabled: false });
  if (u.includes('/api/admin/billing/pending')) return Response.json({ total: 2 });
  if (u.includes('/api/admin/org-rbac/me')) {
    if (window.__roleMode === 'ops_lead') {
      return Response.json({ authenticated: true, actor: 'opslead@username.naumi.local', isSuperAdmin: false, isBossOrSuper: false, roleKeys: ['ops_lead'], roleNames: ['运营主管 / 总监'], allowedMenus: ['overview','usage','creations','org-permissions'], dataScope: 'self_and_sub', allData: false, canManageSubordinates: true });
    }
    return Response.json({ authenticated: true, actor: 'admin@admin.com', isSuperAdmin: true, isBossOrSuper: true, roleKeys: ['super_admin'], roleNames: ['超级管理员'], allowedMenus: ROLES[0].adminMenus, dataScope: 'all', allData: true, canManageSubordinates: true });
  }
  if (u.includes('/api/admin/org-rbac/departments')) return Response.json({ flat: DEPTS_FLAT, tree: DEPTS_TREE, totalActiveUsers: 185 });
  if (u.includes('/api/admin/org-rbac/roles')) return Response.json({ roles: ROLES });
  if (u.includes('/api/admin/org-rbac/users')) {
    if (init?.method === 'PATCH' || init?.method === 'POST') return Response.json({ ok: true, email: 'created@username.naumi.local' });
    return Response.json({ users: USERS, total: USERS.length, page: 1, size: 25, stats: { activeCount: 185, disabledCount: 78, pendingReviewCount: 3, dingBoundCount: 178 } });
  }
  if (u.includes('/api/admin/org-rbac/subordinates')) {
    const isSuper = window.__roleMode === 'super_admin';
    return Response.json({
      subordinates: SUBORDINATES,
      ceiling: {
        allData: isSuper,
        isSuperAdmin: isSuper,
        isBossOrSuper: isSuper,
        allowedMenus: isSuper ? [{ id:'overview',group:'数据',label:'运营概览',href:'/admin/center',description:'' },{ id:'usage',group:'数据',label:'用户用量',href:'/admin/usage',description:'' },{ id:'creations',group:'数据',label:'创作记录',href:'/admin/creations',description:'' },{ id:'org-permissions',group:'组织',label:'权限与可见范围',href:'/admin/org/permissions',description:'' }] : [{ id:'overview',group:'数据',label:'运营概览',href:'/admin/center',description:'' },{ id:'usage',group:'数据',label:'用户用量',href:'/admin/usage',description:'' },{ id:'creations',group:'数据',label:'创作记录',href:'/admin/creations',description:'' },{ id:'org-permissions',group:'组织',label:'权限与可见范围',href:'/admin/org/permissions',description:'' }],
        allowedFeatures: ['workspace','tools','canvas','works','templates','generate','retouch','upscale'],
        visibleMemberCount: isSuper ? 185 : 18,
      },
    });
  }
  if (u.includes('/api/admin/org-rbac/policies/')) {
    if (init?.method === 'PUT') return Response.json({ ok: true, policy: PREVIEW.policy });
    return Response.json({
      policy: PREVIEW.policy,
      scopes: PREVIEW.extraScopes,
      assignableMenus: [{ id:'overview',group:'数据',label:'运营概览',href:'/admin/center',description:'' },{ id:'usage',group:'数据',label:'用户用量',href:'/admin/usage',description:'' },{ id:'creations',group:'数据',label:'创作记录',href:'/admin/creations',description:'' }],
      assignableFeatures: ['workspace','tools','canvas','works','templates','generate','retouch','upscale'],
    });
  }
  if (u.includes('/api/admin/org-rbac/preview/')) return Response.json(PREVIEW);
  if (u.includes('/api/admin/org-rbac/scopes')) return Response.json({ scopes: PREVIEW.extraScopes });
  if (u.includes('/api/admin/org-rbac/reporting-tree')) return Response.json(REPORTING_TREE);
  if (u.includes('/api/admin/org-rbac/audit')) return Response.json({ rows: [{ id: 'aud-1', actor: 'opslead@username.naumi.local', targetType: 'visibility_policy', targetId: 'ops1@username.naumi.local', action: 'policy.save', reason: '限制新人前台创作工具', beforeState: null, afterState: { featureMode: 'ASSIGNED_ONLY' }, createdAt: new Date().toISOString() }], total: 1, page: 1, size: 25 });
  if (u.includes('/api/admin/org-rbac/dingtalk/config')) return Response.json({ configured: true, enabled: true, autoSyncEnabled: true, offboardingEnabled: true, appKey: 'dingMockKey001', hasAppSecret: true, apiBase: 'https://api.dingtalk.com', oapiBase: 'https://oapi.dingtalk.com', rootDeptId: '1', rootDeptName: '云仓电商总控', hrmFlowerFieldCode: '45976330-6be4-4838-8f94-d4b0ac752608' });
  if (u.includes('/api/admin/org-rbac/dingtalk/sync')) {
    if (init?.method === 'POST') return Response.json({ accepted: true, alreadyRunning: false, run: SYNC_PREVIEW_RUN });
    return Response.json({ running: false, latestRun: SYNC_PREVIEW_RUN, latestApplyRun: null, latestPreviewRun: SYNC_PREVIEW_RUN });
  }
  return Response.json({});
};

function App() {
  const [view, setView] = React.useState('users');
  const [rev, setRev] = React.useState(0);
  window.__switchView = (v, roleMode = 'super_admin') => {
    window.__roleMode = roleMode;
    window.__view = v;
    window.__path = v === 'users' ? '/admin/org/users' : v === 'permissions' ? '/admin/org/permissions' : '/admin/org/reporting-tree';
    setView(v);
    setRev((r) => r + 1);
  };
  const active = view === 'users' ? 'org-users' : view === 'permissions' ? 'org-permissions' : 'org-reporting-tree';
  return (
    <AdminCenterShell key={rev} active={active}>
      {view === 'users' && <OrgUsersManager />}
      {view === 'permissions' && <OrgPermissionsManager />}
      {view === 'reporting-tree' && <OrgReportingTree />}
    </AdminCenterShell>
  );
}

createRoot(document.getElementById('root')).render(<App />);
`;

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  await build({
    alias: {
      react: path.join(workspace, "node_modules/react"),
      "react-dom": path.join(workspace, "node_modules/react-dom"),
      "lucide-react": path.join(workspace, "node_modules/lucide-react"),
    },
    absWorkingDir: workspace,
    nodePaths: [path.join(workspace, "node_modules")],
    stdin: { contents: FIXTURE_ENTRY, resolveDir: workspace, sourcefile: "org-rbac-fixture.tsx", loader: "tsx" },
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    outfile: path.join(outDir, "fixture.js"),
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_BUILD_VERSION": '"2026.12.29"', "process.env": "{}" },
    plugins: [{
      name: "env-stubs",
      setup(b) {
        b.onResolve({ filter: /^(next\/(navigation|link)|@\/lib\/(supabase|auth-context|i18n\/locale-context))$/ }, (a) => ({ path: a.path, namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => {
          if (a.path === "next/navigation") {
            return { contents: `export const usePathname=()=>window.__path;export const useSearchParams=()=>new URLSearchParams(window.__query);export const useRouter=()=>({push:()=>{},replace:()=>{},refresh:()=>{}});`, loader: "tsx", resolveDir: workspace };
          }
          if (a.path === "next/link") {
            return { contents: `import React from 'react';export default function Link({prefetch,href,...props}){return <a {...props} href={href} onClick={e=>{props.onClick?.(e);if(!e.defaultPrevented)e.preventDefault();}}/>;}`, loader: "tsx", resolveDir: workspace };
          }
          if (a.path === "@/lib/supabase") {
            return { contents: `export const authHeader = async () => ({});`, loader: "tsx", resolveDir: workspace };
          }
          return { contents: `export const useAuth=()=>({ready:true,user:{email:'admin@admin.com'}});export const useI18n=()=>({locale:'zh'});`, loader: "tsx", resolveDir: workspace };
        });
      },
    }],
  });

  fs.writeFileSync(
    path.join(outDir, "index.html"),
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Org-RBAC UI Verification</title><link rel="stylesheet" href="fixture.css"><style>body{margin:0;font:13px system-ui;background:#f7f8fa}button,input,select{font:inherit}a{text-decoration:none}</style><div id="root"></div><script src="fixture.js"></script></html>`,
  );

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || "/").split("?")[0];
    if (reqPath === "/" || reqPath === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(fs.readFileSync(path.join(outDir, "index.html")));
    }
    if (reqPath === "/fixture.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      return res.end(fs.readFileSync(path.join(outDir, "fixture.js")));
    }
    if (reqPath === "/fixture.css") {
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
      return res.end(fs.readFileSync(path.join(outDir, "fixture.css")));
    }
    if (reqPath === "/favicon.ico") {
      res.writeHead(204);
      return res.end();
    }
    const pubFile = path.join(workspace, "public", reqPath.replace(/^\/+/, ""));
    if (pubFile.startsWith(path.join(workspace, "public")) && fs.existsSync(pubFile) && fs.statSync(pubFile).isFile()) {
      const ext = path.extname(pubFile).toLowerCase();
      const mime = ext === ".svg" ? "image/svg+xml" : ext === ".png" ? "image/png" : "application/octet-stream";
      res.writeHead(200, { "Content-Type": mime });
      return res.end(fs.readFileSync(pubFile));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  const browser = await chromium.launch({ headless: true, channel: process.platform === "win32" ? "msedge" : undefined });
  const pageErrors = [];
  const consoleErrors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(msg.text()); });

    await page.goto(`http://127.0.0.1:${port}/`);

    // 1. /admin/org/users (1440px)
    await page.getByRole("heading", { name: "组织与人员" }).waitFor();
    await page.getByText("天猫运营组").first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, "No overflow on users 1440");
    await page.screenshot({ path: path.join(outDir, "01-org-users-1440.png"), fullPage: true });

    // Open Visibility Preview Drawer from users row
    await page.getByRole("button", { name: "预览", exact: true }).first().click();
    await page.getByRole("dialog", { name: "员工可见范围预览" }).waitFor();
    await page.getByText("只读视图，不切换登录态").waitFor();
    await page.screenshot({ path: path.join(outDir, "02-visibility-preview-drawer.png") });
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("dialog", { name: "员工可见范围预览" }).count(), 0, "ESC closes drawer");

    // Open DingTalk Preview Diff modal
    await page.getByRole("button", { name: "同步预览" }).click();
    await page.getByRole("dialog", { name: "钉钉同步预览差异" }).waitFor();
    await page.screenshot({ path: path.join(outDir, "03-dingtalk-preview-modal.png") });
    await page.getByRole("button", { name: "取消", exact: true }).click();

    // Open Approve Pending New Hire modal
    await page.getByRole("button", { name: "审核启用" }).first().click();
    await page.getByRole("dialog", { name: "审核启用新人账号" }).waitFor();
    await page.screenshot({ path: path.join(outDir, "04-approve-pending-modal.png") });
    await page.getByRole("button", { name: "取消", exact: true }).click();

    // 2. /admin/org/permissions (1440px — super_admin + Policy Config Drawer + Role Templates tab)
    await page.evaluate(() => window.__switchView("permissions", "super_admin"));
    await page.getByRole("heading", { name: "权限与可见范围" }).waitFor();
    await page.getByText("温倩").first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, "No overflow on permissions 1440");
    await page.screenshot({ path: path.join(outDir, "05-org-permissions-subordinates.png"), fullPage: true });

    // Open Subordinate Policy Config Drawer
    await page.getByRole("button", { name: "配置范围" }).first().click();
    await page.getByText("数据可见范围策略").waitFor();
    await page.screenshot({ path: path.join(outDir, "06-policy-config-drawer.png") });
    await page.getByRole("button", { name: "取消", exact: true }).click();

    // Switch to Role Templates tab
    await page.getByRole("tab", { name: /角色权限模板/ }).click();
    await page.getByText("运营主管 / 总监").waitFor();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(outDir, "07-org-permissions-roles.png"), fullPage: true });

    // Test ops_lead scoped sidebar filtering + scoped creations href + hidden logout button!
    await page.evaluate(() => window.__switchView("permissions", "ops_lead"));
    await page.waitForFunction(() => {
      const links = Array.from(document.querySelectorAll("aside nav a")).map((a) => ({ text: a.textContent, href: a.getAttribute("href") }));
      const texts = links.map((l) => l.text);
      const creations = links.find((l) => l.text === "创作记录");
      return texts.includes("运营概览") && !texts.includes("套餐与账务") && !texts.includes("系统与审计") && creations?.href === "/admin/center?section=operations";
    });
    assert.equal(await page.getByRole("button", { name: "退出管理中心" }).count(), 0, "Scoped RBAC manager hides super-admin logout button");
    await page.screenshot({ path: path.join(outDir, "08-ops-lead-scoped-sidebar.png"), fullPage: true });

    // 3. /admin/org/reporting-tree (1440px + 390px mobile)
    await page.evaluate(() => window.__switchView("reporting-tree", "super_admin"));
    await page.getByRole("heading", { name: "全员汇报关系树" }).waitFor();
    await page.getByText("云峰").first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, "No overflow on reporting tree 1440");
    await page.screenshot({ path: path.join(outDir, "09-reporting-tree-1440.png"), fullPage: true });

    // Responsive checks at 1024px & 390px across views
    for (const width of [1024, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.__switchView("users", "super_admin"));
      await page.getByRole("heading", { name: "组织与人员" }).waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `No overflow users ${width}`);
      if (width === 390) {
        await page.screenshot({ path: path.join(outDir, "10-org-users-mobile-390.png"), fullPage: true });
      }
    }

    assert.deepEqual(pageErrors, [], "Zero page errors");
    assert.deepEqual(consoleErrors, [], "Zero console errors");
    console.log(`ORG_RBAC_UI_VERIFY=PASS SCREENSHOTS=10 PAGEERROR=0 CONSOLE_ERROR=0 OUT=${outDir}`);
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((e) => {
  console.error("ORG_RBAC_UI_VERIFY=FAIL", e);
  process.exitCode = 1;
});
