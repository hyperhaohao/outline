FROM node:26.13.1-bookworm-slim
ARG PANDOC_VERSION=3.14
ENV PUPPETEER_SKIP_DOWNLOAD=true PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
RUN apt-get update && apt-get install -y --no-install-recommends chromium python3 curl ca-certificates fonts-noto-cjk && rm -rf /var/lib/apt/lists/*
RUN curl --http1.1 -fL --retry 5 --retry-all-errors "https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/pandoc-${PANDOC_VERSION}-linux-amd64.tar.gz" -o /tmp/pandoc.tar.gz && tar -xzf /tmp/pandoc.tar.gz -C /tmp && cp /tmp/pandoc-${PANDOC_VERSION}/bin/pandoc /usr/local/bin/pandoc && rm -rf /tmp/pandoc*
RUN npm install --global @mermaid-js/mermaid-cli@11.12.0 && npm cache clean --force
ENV HOME=/tmp XDG_CONFIG_HOME=/tmp XDG_CACHE_HOME=/tmp
RUN apt-get update && apt-get install -y --no-install-recommends python3-lxml && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN mkdir -p /app/licenses && cp /usr/share/common-licenses/GPL-2 /app/licenses/pandoc-GPL-2.txt && cp /usr/local/lib/node_modules/@mermaid-js/mermaid-cli/LICENSE /app/licenses/mermaid-cli-MIT.txt && pandoc --version > /app/licenses/pandoc-version.txt
COPY server.mjs template.py verify.py puppeteer.json mermaid.json ./
RUN python3 /app/template.py && chown -R node:node /app
USER node
EXPOSE 8090
CMD ["node", "/app/server.mjs"]
