FROM node:24.22.1-bookworm

WORKDIR /usr/src/coding-box

COPY package.json package-lock.json ./
COPY vendor ./vendor
# Use the headers bundled with the pinned Node image for native builds.
RUN --mount=type=cache,target=/root/.npm \
  npm_package_config_node_gyp_nodedir=/usr/local npm ci --no-fund

COPY . .

EXPOSE 3333 4200
