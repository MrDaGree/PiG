FROM golang:1.27.5-bookworm AS build
WORKDIR /src
ENV GOWORK=off CGO_ENABLED=0
COPY go.mod go.sum ./
RUN go mod download && go build -trimpath -o /out/pig github.com/Pi-in-Go/PiG/cmd/pig
COPY . .
RUN go build -trimpath -o /out/pig-roam ./cmd/pig-roam

FROM build AS skin
ARG PIG_ROAM_SKIN=default
RUN set -eu; mkdir /skin; case "$PIG_ROAM_SKIN" in \
      default) exit 0 ;; \
      hermes|opencode|dsh) ;; \
      *) echo "PIG_ROAM_SKIN must be default, hermes, opencode or dsh" >&2; exit 1 ;; \
    esac; \
    cp -R "skins/$PIG_ROAM_SKIN/." /skin/; \
    rm /skin/harness.json

FROM node:26-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git openssh-client ripgrep bash curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -s /bin/bash -u 10001 roam && install -d -o roam -g roam /workspace /home/roam/.pig-roam
COPY plugins/pi-ast-grep/package*.json /opt/roam-plugins/pi-ast-grep/
RUN cd /opt/roam-plugins/pi-ast-grep && npm ci --no-audit --no-fund \
    && node_modules/.bin/ast-grep --version | grep -Fx 'ast-grep 0.43.0'
COPY plugins/ /opt/roam-plugins/
COPY --from=build /out/pig /opt/roam-plugins/pig
COPY --from=build /out/pig-roam /usr/local/bin/
COPY --chmod=755 plugins/pig.sh /usr/local/bin/pig
COPY --from=skin /skin/ /opt/roam-skin/
COPY docker-entrypoint.sh /usr/local/bin/pig-roam-entrypoint
ARG PIG_ROAM_SKIN=default
ENV PIG_ROAM_SKIN_DIR=/opt/roam-skin PIG_ROAM_SKIN=$PIG_ROAM_SKIN
USER roam
ENV HOME=/home/roam SHELL=/bin/bash
WORKDIR /workspace
EXPOSE 8799
ENTRYPOINT ["/usr/local/bin/pig-roam-entrypoint"]
CMD ["server","--host","0.0.0.0","--port","8799","--allow-remote","--allow-remote-terminal","--cwd","/workspace"]
