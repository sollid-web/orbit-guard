# One service: the API, the agent and the built app on a single port.
FROM node:22-slim AS build
WORKDIR /srv
COPY package.json package-lock.json ./
COPY app/package.json app/
COPY agent/package.json agent/
COPY server/package.json server/
COPY e2e/package.json e2e/
RUN npm ci --ignore-scripts
COPY app app
RUN npm run build

FROM node:22-slim
WORKDIR /srv
ENV NODE_ENV=production TRUST_PROXY=1
COPY package.json package-lock.json .env.example ./
COPY app/package.json app/
COPY agent/package.json agent/
COPY server/package.json server/
COPY e2e/package.json e2e/
RUN npm ci --omit=dev --ignore-scripts --workspace server --workspace agent && npm cache clean --force
COPY agent/src agent/src
COPY server/src server/src
COPY testnet-proof.json ./
COPY --from=build /srv/app/dist app/dist
RUN mkdir -p server/.data && chown node:node server/.data
USER node
EXPOSE 4021
# .env.example holds only public IDs; secrets come from the host's environment, which wins.
CMD ["node", "--env-file=.env.example", "--import", "tsx", "server/src/index.ts"]
