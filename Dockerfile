FROM node:20-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY . .
ENV PORT=7000 DATA_DIR=/data
VOLUME /data
EXPOSE 7000
CMD ["node","server.js"]
