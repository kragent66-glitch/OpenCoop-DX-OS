# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
COPY templates/ templates/
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /lychee-orchard .

# No shell, no package manager: only the binary. The time zone data is inside it (time/tzdata).
FROM scratch
COPY --from=build /lychee-orchard /lychee-orchard
# dxos runs every app as 10001:10001 with a read-only root file system; the app writes no file.
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/lychee-orchard"]
