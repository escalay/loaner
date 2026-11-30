# VHS with Node and the published SDK, for record.sh
FROM ghcr.io/charmbracelet/vhs:v0.12.1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils fonts-jetbrains-mono \
  && arch=$(dpkg --print-architecture | sed 's/amd64/x64/') \
  && curl -fsSL "https://nodejs.org/dist/v24.21.0/node-v24.21.0-linux-${arch}.tar.xz" | tar -xJ -C /usr/local --strip-components=1 \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /demo
RUN echo '{"type":"module"}' > package.json && npm install --silent loaner-sdk
