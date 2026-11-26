# Métis VibeApps container: landing page + desktop sign-in hand-off. No npm dependencies.
FROM node:22-alpine

ARG APP_BASE_PATH=/
ENV NODE_ENV=production \
    PORT=8080 \
    APP_BASE_PATH=${APP_BASE_PATH} \
    METIS_ALLOWED_DOMAINS=mantu.com

# Degraded mode until the VibeApps proxy can prove a request came through it (docs/design/VIBEAPPS-AUTH.md §4.3).
# The app refuses to start with this value in prod.
ENV METIS_TRUST_MODE=unverified

WORKDIR /app
COPY package.json server.mjs ./
COPY src ./src
COPY public ./public

USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
