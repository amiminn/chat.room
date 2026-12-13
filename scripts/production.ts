import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";

type D1DatabaseConfig = {
  binding: string;
  database_name: string;
  database_id?: string;
  remote?: boolean;
  [key: string]: unknown;
};

type WranglerConfig = {
  $schema?: string;
  name?: string;
  main?: string;
  compatibility_date?: string;
  compatibility_flags?: string[];
  workers_dev?: boolean;
  routes?: Array<{ pattern: string; custom_domain: true }>;
  vars?: Record<string, string>;
  assets?: Record<string, unknown>;
  durable_objects?: Record<string, unknown>;
  migrations?: Array<Record<string, unknown>>;
  d1_databases?: D1DatabaseConfig[];
  [key: string]: unknown;
};

type ProductionSettings = {
  domain: string;
  workerName: string;
  databaseName: string;
  databaseId: string;
  workersDev: boolean;
};

const baseConfigPath = "wrangler.jsonc";
const productionConfigPath =
  process.env.PRODUCTION_CONFIG_FILE?.trim() || "wrangler.production.jsonc";
const productionEnvPath =
  process.env.PRODUCTION_ENV_FILE?.trim() || ".env";

const parseEnvFile = async (path: string) => {
  if (!existsSync(path)) return {};

  const content = await readFile(path, "utf8");
  const values: Record<string, string> = {};

  for (const line of content.split("\n")) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) continue;

    const normalized = trimmed.startsWith("export ")
      ? trimmed.slice("export ".length).trim()
      : trimmed;
    const separatorIndex = normalized.indexOf("=");

    if (separatorIndex === -1) continue;

    const key = normalized.slice(0, separatorIndex).trim();
    const rawValue = normalized.slice(separatorIndex + 1).trim();

    values[key] = rawValue.replace(/^(['"])(.*)\1$/, "$2");
  }

  return values;
};

const required = (env: Record<string, string | undefined>, key: string) => {
  const value = env[key]?.trim();

  if (!value) {
    throw new Error(`${key} wajib diisi di ${productionEnvPath}`);
  }

  return value;
};

const normalizeBoolean = (value: string | undefined, fallback: boolean) => {
  if (!value?.trim()) return fallback;

  return ["1", "true", "yes", "y", "on"].includes(
    value.trim().toLowerCase(),
  );
};

const normalizeDomain = (value: string) => {
  const input = value.includes("://") ? value : `https://${value}`;
  const url = new URL(input);

  if (
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("DOMAIN harus hostname tanpa path, query, port, atau credential");
  }

  if (url.hostname.includes("*")) {
    throw new Error("DOMAIN custom domain tidak boleh memakai wildcard");
  }

  return url.hostname.toLowerCase();
};

const validateWorkerName = (value: string) => {
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value)) {
    throw new Error(
      "WORKER_NAME hanya boleh berisi huruf kecil, angka, dan dash",
    );
  }

  return value;
};

const readBaseConfig = async () => {
  const content = await readFile(baseConfigPath, "utf8");

  return Bun.JSONC.parse(content) as WranglerConfig;
};

const resolveDatabaseId = async (
  env: Record<string, string | undefined>,
  baseConfig: WranglerConfig,
  databaseName: string,
) => {
  const configuredId = env.DB_ID?.trim();

  if (configuredId) return configuredId;

  const matchingBinding = baseConfig.d1_databases?.find(
    (database) => database.database_name === databaseName,
  );

  if (
    matchingBinding?.database_id &&
    matchingBinding.database_id !== "00000000-0000-0000-0000-000000000000"
  ) {
    return matchingBinding.database_id;
  }

  const child = Bun.spawn(["bunx", "wrangler", "d1", "list", "--json"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(
      `DB_ID kosong dan lookup D1 gagal. Isi DB_ID di ${productionEnvPath}.\n${stderr.trim()}`,
    );
  }

  const databases = JSON.parse(stdout) as Array<{ uuid: string; name: string }>;
  const matchingDatabase = databases.find(
    (database) => database.name === databaseName,
  );

  if (!matchingDatabase) {
    throw new Error(
      `D1 database ${databaseName} tidak ditemukan. Buat DB atau isi DB_ID di ${productionEnvPath}`,
    );
  }

  return matchingDatabase.uuid;
};

const loadProductionSettings = async (baseConfig: WranglerConfig) => {
  const fileEnv = await parseEnvFile(productionEnvPath);
  const env = { ...fileEnv, ...process.env };
  const databaseName = required(env, "DB_NAME");

  return {
    env,
    settings: {
      domain: normalizeDomain(required(env, "DOMAIN")),
      workerName: validateWorkerName(required(env, "WORKER_NAME")),
      databaseName,
      databaseId: await resolveDatabaseId(env, baseConfig, databaseName),
      workersDev: normalizeBoolean(env.WORKERS_DEV, false),
    } satisfies ProductionSettings,
  };
};

const createProductionConfig = async () => {
  const baseConfig = await readBaseConfig();
  const { env, settings } = await loadProductionSettings(baseConfig);
  const baseD1 = baseConfig.d1_databases?.[0] ?? {
    binding: "DB",
    database_name: settings.databaseName,
  };
  const productionD1 = { ...baseD1 };

  delete productionD1.remote;

  const runtimeVars = [
    "APP_NAME",
    "RATE_LIMIT_MAX_REQUESTS",
    "RATE_LIMIT_WINDOW_SECONDS",
    "RATE_LIMIT_BLOCK_SECONDS",
    "ATTACHMENT_MAX_BYTES",
    "TERABOX_APP_ID",
    "TERABOX_BASE_URL",
    "TERABOX_UPLOAD_URL",
  ].reduce<Record<string, string>>((values, key) => {
    const value = env[key]?.trim();

    if (value) values[key] = value;

    return values;
  }, {});

  const config: WranglerConfig = {
    ...baseConfig,
    name: settings.workerName,
    workers_dev: settings.workersDev,
    routes: [{ pattern: settings.domain, custom_domain: true }],
    vars: {
      ...baseConfig.vars,
      ...runtimeVars,
    },
    d1_databases: [
      {
        ...productionD1,
        binding: "DB",
        database_name: settings.databaseName,
        database_id: settings.databaseId,
      },
    ],
  };

  await writeFile(productionConfigPath, `${JSON.stringify(config, null, 2)}\n`);

  return settings;
};

const printTarget = (settings: ProductionSettings) => {
  console.log(`Production config: ${productionConfigPath}`);
  console.log(`Worker: ${settings.workerName}`);
  console.log(`Domain: ${settings.domain}`);
  console.log(`D1: ${settings.databaseName} (${settings.databaseId})`);
};

const runWrangler = async (args: string[]) => {
  const settings = await createProductionConfig();

  printTarget(settings);

  const child = Bun.spawn(
    ["bunx", "wrangler", ...args, "--config", productionConfigPath],
    {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    },
  );

  process.exitCode = await child.exited;
};

const syncSecrets = async () => {
  const settings = await createProductionConfig();
  const fileEnv = await parseEnvFile(productionEnvPath);
  const env = { ...fileEnv, ...process.env };
  const secretKey = required(env, "SECRET_KEY");
  const secrets: Record<string, string> = {
    SECRET_KEY: secretKey,
    SESSION_SECRET: env.SESSION_SECRET?.trim() || secretKey,
  };

  // TeraBox session credentials are optional; attachments stay disabled without TERABOX_NDUS.
  for (const key of [
    "TERABOX_NDUS",
    "TERABOX_JS_TOKEN",
    "TERABOX_BROWSER_ID",
    "TERABOX_BDSTOKEN",
  ]) {
    const value = env[key]?.trim();

    if (value) secrets[key] = value;
  }

  printTarget(settings);

  const child = Bun.spawn(
    ["bunx", "wrangler", "secret", "bulk", "--config", productionConfigPath],
    {
      stdin: "pipe",
      stdout: "inherit",
      stderr: "inherit",
    },
  );

  child.stdin.write(JSON.stringify(secrets));
  child.stdin.end();
  process.exitCode = await child.exited;
};

const [action = "config", ...args] = process.argv.slice(2);

try {
  if (action === "config") {
    printTarget(await createProductionConfig());
  } else if (action === "run") {
    if (args.length === 0) throw new Error("Command Wrangler belum diberikan");

    await runWrangler(args);
  } else if (action === "secrets") {
    await syncSecrets();
  } else {
    throw new Error(`Action tidak dikenal: ${action}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
