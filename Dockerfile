FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/qr/package.json packages/qr/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm --filter @qr-universe/api deploy --prod --legacy /out

FROM node:22-alpine
ENV NODE_ENV=production WEB_DIR=/app/web
WORKDIR /app
COPY --from=build /out ./
COPY --from=build /repo/apps/web/build ./web
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
