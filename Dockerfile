# Yeşil Bahçe Manav borç botu — ek paket yok, yalnız Node'un kendi modülleri.
FROM node:24-bookworm-slim
ENV NODE_ENV=production TZ=Europe/Istanbul
WORKDIR /app
COPY package.json ./
COPY src ./src
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.js"]
