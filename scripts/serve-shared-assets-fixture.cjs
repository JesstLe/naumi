// Actual Next app, native sessions and isolated PostgreSQL. No suppliers.
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  cp = require("node:child_process"),
  crypto = require("node:crypto"),
  { build } = require("esbuild"),
  { Pool } = require("pg"),
  sharp = require("sharp");
const tsconfigPath = path.join(process.cwd(), "tsconfig.json"),
  tsconfigOriginal = fs.readFileSync(tsconfigPath);
const out = path.resolve(
    process.env.EVIDENCE_OUT || "output/shared-assets-browser",
  ),
  name = "shared-assets-browser-" + crypto.randomUUID(),
  label = "naumi.shared-assets-browser=" + name;
fs.mkdirSync(out, { recursive: true });
let app, server, pool;
const run = (args) => {
  const r = cp.spawnSync("docker", args, {
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0) throw Error(r.stderr);
  return r.stdout.trim();
};
(async () => {
  run([
    "run",
    "-d",
    "--name",
    name,
    "--label",
    label,
    "--memory",
    "256m",
    "--cpus",
    "1",
    "-p",
    "127.0.0.1::5432",
    "-e",
    "POSTGRES_PASSWORD=fixture-only",
    "postgres:16-alpine",
  ]);
  const port = JSON.parse(run(["inspect", name]))[0].NetworkSettings.Ports[
    "5432/tcp"
  ][0].HostPort;
  Object.assign(process.env, {
    DATABASE_URL: `postgresql://postgres:fixture-only@127.0.0.1:${port}/postgres?sslmode=disable`,
    STORAGE_DRIVER: "local",
    MEDIA_PRIVATE: "1",
    MEDIA_DIR: path.join(out, "media"),
    SETTINGS_SECRET: "shared-assets-real-next-fixture-secret-32-characters",
    NAUMI_MULTI_USER: "1",
    NAUMI_APPLICATION_TASK_EXECUTION: "worker",
    VIDEO_WORKER_DISABLED: "1",
    VIDEO_WORKER_SECRET: "fixture-worker-secret-standalone-32-characters-only",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_DIST_DIR:
      process.env.SHARED_ASSET_BROWSER_PRODUCTION === "1"
        ? ".next-enterprise-assets-build"
        : ".next-shared-assets",
    NEXT_PUBLIC_SUPABASE_URL: "",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
    OPENAI_API_KEY: "",
    OPENAI_BASE_URL: "http://127.0.0.1:1/no-provider",
  });
  let ready = false;
  for (let i = 0; i < 40; i++) {
    const c = new Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 500,
    });
    try {
      await c.query("SELECT 1");
      ready = true;
    } catch {
    } finally {
      await c.end();
    }
    if (ready) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!ready) throw Error("PG not ready");
  fs.mkdirSync(path.join(process.cwd(), "output/shared-assets-fixture"), {
    recursive: true,
  });
  await build({
    stdin: {
      contents: `export * as db from './src/lib/db';export * as schema from './src/lib/shared-assets/schema';export * as auth from './src/lib/native-auth';export * as assets from './src/lib/shared-assets/service';`,
      resolveDir: process.cwd(),
    },
    outfile: path.join(
      process.cwd(),
      "output/shared-assets-fixture/runtime.cjs",
    ),
    bundle: true,
    platform: "node",
    packages: "external",
    format: "cjs",
    tsconfig: "tsconfig.json",
    plugins: [
      {
        name: "official-lucide-esm",
        setup(b) {
          b.onResolve({ filter: /^lucide-react$/ }, () => ({
            path: path.join(
              process.cwd(),
              "node_modules/lucide-react/dist/esm/lucide-react.js",
            ),
          }));
        },
      },
    ],
  });
  const api = require(
    path.join(process.cwd(), "output/shared-assets-fixture/runtime.cjs"),
  );
  await api.schema.ensureSharedAssetSchema();
  pool = api.db.getPool();
  await pool.query(
    "INSERT INTO app_settings(k,v) VALUES('admin_password_hash','fixture-no-login'),('multi_user_enabled','1') ON CONFLICT(k) DO UPDATE SET v=EXCLUDED.v",
  );
  const enterprise = crypto.randomUUID(),
    owner = "owner-assets@fixture.test",
    member = "member-assets@fixture.test";
  for (const email of [owner, member]) {
    await api.db.getOrCreateUser(email, email === owner ? "林夏" : "陈舟");
    await pool.query(
      "INSERT INTO app_identity_subjects(subject_id,account_email) VALUES($1,$2)",
      [crypto.randomUUID(), email],
    );
  }
  await pool.query(
    "INSERT INTO app_account_teams(id,name,owner_email,authorized_until) VALUES($1,'青禾设计',$2,now()+interval '1 year')",
    [enterprise, owner],
  );
  await pool.query("INSERT INTO app_enterprise_settings(team_id) VALUES($1)", [
    enterprise,
  ]);
  await pool.query(
    "INSERT INTO app_team_access_grants(email,scope,created_by,updated_by) VALUES($1,'owned','fixture','fixture')",
    [owner],
  );
  await pool.query(
    "INSERT INTO app_enterprise_members(enterprise_id,email,supervisor_email,employment) VALUES($1,$2,$3,'permanent')",
    [enterprise, member, owner],
  );
  await pool.query(
    "INSERT INTO app_identity_organizations(enterprise_id,subject_id,organization) SELECT $1,subject_id,$3::jsonb FROM app_identity_subjects WHERE account_email=$2",
    [enterprise, member, JSON.stringify({ homeGroup: "ecommerce-production" })],
  );
  const picture = await sharp({
    create: {
      width: 420,
      height: 320,
      channels: 4,
      background: { r: 125, g: 175, b: 150, alpha: 0 },
    },
  })
    .composite([
      {
        input: Buffer.from(
          '<svg width="420" height="320"><rect x="150" y="60" width="120" height="220" rx="25" fill="#f2e7c4"/><rect x="158" y="50" width="104" height="40" rx="10" fill="#bd9452"/><text x="210" y="175" text-anchor="middle" fill="#73724e" font-size="20">NAUMI</text></svg>',
        ),
      },
    ])
    .png()
    .toBuffer();
  fs.writeFileSync(path.join(out, "product.png"), picture);
  fs.writeFileSync(
    path.join(out, "product-v2.png"),
    await sharp(picture).modulate({ hue: 100 }).png().toBuffer(),
  );
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    if (u.pathname === "/shutdown") {
      res.end("fixture closing");
      setTimeout(() => void close(), 50);
      return;
    }
    if (u.pathname === "/session") {
      const actor = u.searchParams.get("actor") === "member" ? member : owner;
      res.setHeader(
        "set-cookie",
        "nv_user=" +
          api.auth.signUserSession(actor, Date.now()) +
          "; Path=/; HttpOnly; SameSite=Lax",
      );
      res.writeHead(302, { location: "http://127.0.0.1:14991/assets" });
      return res.end();
    }
    if (u.pathname === "/state") {
      const assets = (
          await pool.query(
            "SELECT id,title,status,current_version,version FROM app_shared_assets ORDER BY created_at",
          )
        ).rows,
        adoptions = (
          await pool.query(
            "SELECT actor,project_key,node_id,version_id FROM app_shared_asset_adoptions ORDER BY created_at",
          )
        ).rows;
      res.setHeader("content-type", "application/json");
      const nodes = (
        await pool.query(
          "SELECT id,email,image_url,canvas_image_version,canvas_image_revision FROM app_artworks",
        )
      ).rows;
      const prompts = (
        await pool.query(
          "SELECT node_id,document FROM app_canvas_image_prompts",
        )
      ).rows;
      return res.end(
        JSON.stringify({ enterprise, assets, adoptions, nodes, prompts }),
      );
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(14990, "127.0.0.1", r));
  const log = fs.createWriteStream(path.join(out, "NEXT.log"));
  app = cp.spawn(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      process.env.SHARED_ASSET_BROWSER_PRODUCTION === "1" ? "start" : "dev",
      "-H",
      "127.0.0.1",
      "-p",
      "14991",
    ],
    {
      cwd: process.cwd(),
      env: process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  app.stdout.pipe(log);
  app.stderr.pipe(log);
  console.log(
    "SHARED_ASSET_FIXTURE=http://127.0.0.1:14990/session NEXT=14991 REAL_PG=YES",
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
  void close();
});
async function close() {
  if (app && app.exitCode === null) {
    if (process.platform === "win32")
      cp.spawnSync("taskkill", ["/PID", String(app.pid), "/T", "/F"], {
        windowsHide: true,
      });
    else app.kill();
  }
  await pool?.end();
  server?.close();
  try {
    const row = JSON.parse(run(["inspect", name]))[0];
    if (row.Config.Labels["naumi.shared-assets-browser"] !== name)
      throw Error("label mismatch");
    run(["rm", "-f", name]);
    console.log("OWNED_PG_STOPPED=YES");
    if (run(["ps", "-a", "--filter", "label=" + label, "--format", "{{.ID}}"]))
      throw Error("Owned fixture remains");
  } catch (e) {
    console.error("FIXTURE_CLEANUP_FAILED", e);
    process.exitCode = 1;
  }
  fs.writeFileSync(tsconfigPath, tsconfigOriginal);
  process.exit(process.exitCode || 0);
}
process.on("SIGINT", close);
process.on("SIGTERM", close);
