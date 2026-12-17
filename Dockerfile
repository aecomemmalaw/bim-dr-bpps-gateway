FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY config.json ./
COPY src ./src
EXPOSE 41223
CMD ["node", "src/server.js"]
