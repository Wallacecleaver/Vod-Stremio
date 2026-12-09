FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=7000 DATA_DIR=/data
# Couche dépendances (cachée tant que package*.json ne change pas)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY server.js ./
COPY lib ./lib
COPY data ./data
COPY public ./public
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 7000
HEALTHCHECK --interval=30s --timeout=3s --start-period=3s CMD wget -qO- http://127.0.0.1:7000/logo.svg >/dev/null || exit 1
USER node
CMD ["node","server.js"]
