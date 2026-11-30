# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /dxos-outbox .

# No shell, no package manager: only the binary (health check: `/dxos-outbox healthcheck`). Writes only /tmp (tmpfs).
FROM scratch
COPY --from=build /dxos-outbox /dxos-outbox
USER 10001:10001
ENTRYPOINT ["/dxos-outbox"]
