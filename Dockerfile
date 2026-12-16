# syntax=docker/dockerfile:1
# mopidy-mcp container image. Defaults to the stdio transport, like the CLI:
#   docker run -i --rm -e MOPIDY_URL=ws://<mopidy-host>:6680/mopidy/ws ghcr.io/mike-computer/mopidy-mcp
# For Streamable HTTP pass `--transport http --host 0.0.0.0` plus a token and
# allowed hosts; see "Docker" in README.md. The image changes no server default.

# Node major matches package.json `engines`; pnpm matches `packageManager`.
ARG NODE_IMAGE=node:24-alpine
ARG PNPM_VERSION=12.29.0

# The build and install stages run on the build platform, so multi-arch builds
# do not emulate them under QEMU. That is safe because installs skip scripts
# and no production dependency is native or platform-specific (no os/cpu
# fields, no .node files); only the runtime stage is target-platform.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS base
ARG PNPM_VERSION
RUN npm install --global --no-fund --no-audit "pnpm@${PNPM_VERSION}"
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# Full install + TypeScript build. Scripts are skipped: `prepare` installs git
# hooks, and the build needs no native modules.
FROM base AS build
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

# Production dependencies only.
FROM base AS prod-deps
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod --ignore-scripts

FROM ${NODE_IMAGE} AS runtime
ARG VERSION=dev
LABEL org.opencontainers.image.title="mopidy-mcp" \
      org.opencontainers.image.description="MCP server that lets AI agents control a Mopidy music server" \
      org.opencontainers.image.source="https://github.com/mike-computer/mopidy_mcp" \
      org.opencontainers.image.url="https://github.com/mike-computer/mopidy_mcp#readme" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      io.modelcontextprotocol.server.name="io.github.mike-computer/mopidy-mcp"
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json LICENSE ./
USER node
# Used only with `--transport http`.
EXPOSE 3000
ENTRYPOINT ["node", "/app/dist/index.js"]
