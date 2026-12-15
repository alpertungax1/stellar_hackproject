FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build:web
ENV NODE_ENV=production
ENV PORT=4173
EXPOSE 4173
CMD ["npx", "tsx", "src/server/index.ts"]
