#!/usr/bin/env node
// CLI entry point: configuration -> one Mopidy connection -> selected transport,
// plus graceful shutdown (design.md D10).
import { ConfigError, loadConfig, type Config } from "./config.js";
import { log } from "./log.js";
import { MopidyClient } from "./mopidy/client.js";
import { createServer } from "./server.js";
import { startHttp } from "./transports/http.js";
import { startStdio } from "./transports/stdio.js";
import type { RunningTransport } from "./transports/types.js";

const SHUTDOWN_DEADLINE_MS = 5000;

function readConfig(): Config {
  try {
    return loadConfig(process.argv.slice(2), process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`mopidy-mcp: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

function main(): void {
  const config = readConfig();
  const client = new MopidyClient({
    url: config.mopidyUrl,
    callTimeoutMs: config.callTimeoutMs,
  });
  const factory = () => createServer({ client, config });
  let transport: RunningTransport | undefined;
  let shuttingDown = false;

  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`Shutting down (${reason})`);
    setTimeout(() => {
      log.warn(
        `Shutdown took longer than ${SHUTDOWN_DEADLINE_MS} ms; exiting anyway`,
      );
      process.exit(0);
    }, SHUTDOWN_DEADLINE_MS).unref();
    try {
      await transport?.close();
      await client.close();
    } catch (error) {
      log.error("Error during shutdown", error);
    }
    // Exit explicitly: mopidy.js may still hold a pending reconnect timer even
    // after close() (it only removes the listener that schedules new ones).
    process.exit(0);
  };

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void shutdown(signal));
  }

  if (config.transport === "stdio") {
    transport = startStdio(factory);
    process.stdin.once("end", () => void shutdown("stdin closed"));
    process.stdin.once("close", () => void shutdown("stdin closed"));
  } else {
    startHttp(factory, config).then(
      (running) => {
        transport = running;
      },
      (error: unknown) => {
        log.error(
          `Could not start the HTTP server on ${config.host}:${config.port}`,
          error,
        );
        process.exit(1);
      },
    );
  }
}

main();
