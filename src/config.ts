// Startup configuration: CLI flags override environment variables; every value
// is validated before the server starts serving.
import { parseArgs } from "node:util";
import { z } from "zod";

export const TOOLSETS = [
  "playback",
  "tracklist",
  "library",
  "mixer",
  "playlists",
  "server",
] as const;
export type Toolset = (typeof TOOLSETS)[number];

export interface Config {
  mopidyUrl: string;
  transport: "stdio" | "http";
  host: string;
  port: number;
  token: string | undefined;
  allowedHosts: string[];
  readOnly: boolean;
  /** Enabled toolsets; always contains `server`. */
  toolsets: Toolset[];
  callTimeoutMs: number;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Setting key -> CLI flag (if any) and env var; also used to label errors. */
export const SETTINGS = {
  mopidyUrl: { flag: "mopidy-url", env: "MOPIDY_URL" },
  transport: { flag: "transport", env: "MOPIDY_MCP_TRANSPORT" },
  host: { flag: "host", env: "MOPIDY_MCP_HOST" },
  port: { flag: "port", env: "MOPIDY_MCP_PORT" },
  token: { flag: undefined, env: "MOPIDY_MCP_TOKEN" },
  allowedHosts: { flag: "allowed-hosts", env: "MOPIDY_MCP_ALLOWED_HOSTS" },
  readOnly: { flag: "read-only", env: "MOPIDY_MCP_READ_ONLY" },
  toolsets: { flag: "toolsets", env: "MOPIDY_MCP_TOOLSETS" },
  callTimeoutMs: { flag: "call-timeout-ms", env: "MOPIDY_MCP_CALL_TIMEOUT_MS" },
} as const satisfies Record<
  keyof Config,
  { flag: string | undefined; env: string }
>;

const commaList = z.string().transform((value) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== ""),
);

/**
 * Normalises an allowed-host entry to the form the SDK's Host/Origin guards
 * compare against (`new URL(...).hostname`): lowercase, no port, IPv6 in
 * brackets. Returns undefined for entries that are not a bare host name.
 */
function normalizeHost(entry: string): string | undefined {
  if (/[\s/@]/.test(entry)) return undefined;
  const bracketed =
    !entry.startsWith("[") && (entry.match(/:/g) ?? []).length >= 2
      ? `[${entry}]`
      : entry;
  return URL.canParse(`http://${bracketed}`)
    ? new URL(`http://${bracketed}`).hostname
    : undefined;
}

const schema = z.object({
  mopidyUrl: z
    .string()
    .default("ws://localhost:6680/mopidy/ws")
    .refine(
      (value) => URL.canParse(value) && /^wss?:$/.test(new URL(value).protocol),
      {
        error:
          "must be a ws:// or wss:// URL, e.g. ws://localhost:6680/mopidy/ws",
      },
    ),
  transport: z
    .enum(["stdio", "http"], { error: "must be one of: stdio, http" })
    .default("stdio"),
  host: z.string().min(1, { error: "must not be empty" }).default("127.0.0.1"),
  port: z.coerce
    .number({ error: "must be an integer between 1 and 65535" })
    .int({ error: "must be an integer between 1 and 65535" })
    .min(1, { error: "must be an integer between 1 and 65535" })
    .max(65535, { error: "must be an integer between 1 and 65535" })
    .default(3000),
  token: z
    .string()
    .optional()
    .transform((value) => (value === "" ? undefined : value)),
  allowedHosts: commaList
    .transform((entries, ctx) => {
      const hosts = entries.map((entry) => ({
        entry,
        host: normalizeHost(entry),
      }));
      for (const { entry, host } of hosts) {
        if (host === undefined) {
          ctx.addIssue({
            code: "custom",
            message: `"${entry}" is not a host name; use names or IPs only, e.g. music.lan,192.168.1.10`,
          });
        }
      }
      return [
        ...new Set(
          hosts.flatMap(({ host }) => (host === undefined ? [] : [host])),
        ),
      ];
    })
    .default([]),
  readOnly: z
    .union([z.boolean(), z.stringbool({ error: "must be true or false" })])
    .default(false),
  toolsets: commaList
    .pipe(
      z.array(
        z.enum(TOOLSETS, {
          error: `must be a comma-separated list of: ${TOOLSETS.join(", ")}`,
        }),
      ),
    )
    .transform((list): Toolset[] => [...new Set<Toolset>([...list, "server"])])
    .default([...TOOLSETS]),
  callTimeoutMs: z.coerce
    .number({ error: "must be a positive integer (milliseconds)" })
    .int({ error: "must be a positive integer (milliseconds)" })
    .positive({ error: "must be a positive integer (milliseconds)" })
    .default(15000),
});

function label(key: keyof Config): string {
  const { flag, env } = SETTINGS[key];
  return flag === undefined ? env : `--${flag} / ${env}`;
}

/**
 * Builds the configuration from CLI arguments (without node/script) and an
 * environment. Throws ConfigError with one message listing every problem.
 */
export function loadConfig(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Config {
  let flags: Record<string, string | boolean | undefined>;
  try {
    flags = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      // Lets `--no-read-only` override MOPIDY_MCP_READ_ONLY=true.
      allowNegative: true,
      options: {
        "mopidy-url": { type: "string" },
        transport: { type: "string" },
        host: { type: "string" },
        port: { type: "string" },
        "allowed-hosts": { type: "string" },
        "read-only": { type: "boolean" },
        toolsets: { type: "string" },
        "call-timeout-ms": { type: "string" },
      },
    }).values;
  } catch (error) {
    throw new ConfigError(
      `Invalid command line: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const raw: Record<string, unknown> = {};
  for (const [key, { flag, env: envName }] of Object.entries(SETTINGS)) {
    // An empty env var (common in compose files and .env templates) means "unset".
    const envValue = env[envName] === "" ? undefined : env[envName];
    raw[key] = (flag === undefined ? undefined : flags[flag]) ?? envValue;
  }

  const result = schema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map((issue) => {
      const key = issue.path[0] as keyof Config;
      return `  ${label(key)}: ${issue.message}`;
    });
    throw new ConfigError(
      `Invalid configuration:\n${[...new Set(lines)].join("\n")}`,
    );
  }
  return result.data;
}
