FROM node:24-bookworm-slim AS toolchain
WORKDIR /app
RUN npm install --global pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM toolchain AS build
RUN pnpm install --frozen-lockfile --config.enable-global-virtual-store=false
COPY index.html vite.config.js ./
COPY src ./src
COPY public ./public
RUN pnpm build

FROM toolchain AS production-dependencies
RUN pnpm install --frozen-lockfile --prod --config.enable-global-virtual-store=false

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5173
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
RUN mkdir -p /app/.data/media && chown -R node:node /app/.data
USER node
EXPOSE 5173
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD ["node","-e","fetch('http://127.0.0.1:5173/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "server/index.js"]
