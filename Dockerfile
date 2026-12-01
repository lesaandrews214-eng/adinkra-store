ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS frontend-build

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY vite.config.js ./
COPY client ./client
RUN npm run build

FROM node:${NODE_VERSION}-alpine

ARG PORT=3000
ENV PORT=${PORT}
ENV NODE_ENV=production
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY catalog.json server.js ./
COPY public ./public
COPY --from=frontend-build /app/dist ./dist

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE ${PORT}

CMD ["node", "server.js"]
