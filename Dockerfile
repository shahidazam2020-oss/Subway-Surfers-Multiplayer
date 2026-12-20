# Runs the multiplayer server and serves the client too (Fly.io, Railway, any Docker host).
FROM node:20-alpine
WORKDIR /app
COPY . .
RUN cd server && npm install --omit=dev
ENV PORT=8080
EXPOSE 8080
CMD ["node", "server/server.js"]
