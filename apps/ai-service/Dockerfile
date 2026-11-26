FROM node:24-alpine

RUN npm install --global pnpm@12.3.4

WORKDIR /workspace

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/ai-service/package.json apps/ai-service/package.json
COPY packages/ai-core/package.json packages/ai-core/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN pnpm install --frozen-lockfile

COPY apps/ai-service apps/ai-service
COPY packages/ai-core packages/ai-core
COPY packages/contracts packages/contracts

ENV NODE_ENV=production
EXPOSE 8082

CMD ["pnpm", "--filter", "@dianping/ai-service", "exec", "tsx", "src/server.ts"]
