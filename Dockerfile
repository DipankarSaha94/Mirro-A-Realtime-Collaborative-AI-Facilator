FROM node:24-slim
WORKDIR /app
COPY package.json *.mjs ./
COPY public ./public
RUN mkdir /data && chown node:node /data
USER node
ENV DB=/data/mirro.sqlite PORT=3000
EXPOSE 3000
CMD ["node","server.mjs"]
