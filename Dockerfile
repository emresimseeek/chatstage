# The data folder is made on the build machine, so that other platforms need no emulation.
FROM --platform=$BUILDPLATFORM node:26.14.0-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389 AS files
RUN mkdir /data

FROM node:26.14.0-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389

WORKDIR /app

COPY --chown=1000:1000 package.json ./
COPY --chown=1000:1000 src ./src
COPY --chown=1000:1000 seed ./seed
COPY --chown=1000:1000 spec ./spec
COPY --chown=1000:1000 ui ./ui

COPY --from=files --chown=1000:1000 /data /data

ENV NODE_ENV=production \
    CHATSTAGE_HOST=0.0.0.0 \
    CHATSTAGE_HTTP_PORT=4700 \
    CHATSTAGE_DATA=/data

USER 1000:1000

EXPOSE 4700 4743

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.CHATSTAGE_HTTP_PORT||'4700')+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "src/main.ts"]
