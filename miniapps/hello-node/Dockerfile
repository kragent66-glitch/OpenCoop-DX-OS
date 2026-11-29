# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
FROM node:22.22-alpine3.24
ENV NODE_ENV=production
COPY app.js core.js db.js /app/
# dxos runs every app as 10001:10001 with a read-only root filesystem; the .js files only need to be readable.
USER 10001:10001
EXPOSE 8080
CMD ["node", "/app/app.js"]
