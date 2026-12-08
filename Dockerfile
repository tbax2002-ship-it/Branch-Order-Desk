FROM node:24-bookworm-slim
WORKDIR /app
COPY server.mjs form.html ./
ENV PORT=8080 DATA_DIR=/data
EXPOSE 8080
CMD ["node","server.mjs"]
