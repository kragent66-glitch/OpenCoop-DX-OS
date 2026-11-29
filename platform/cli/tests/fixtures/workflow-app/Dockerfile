# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 OpenTea Developers
FROM python:3.12.15-slim-bookworm
# Installed at build time: the app network has no internet access at run time.
RUN pip install --no-cache-dir "psycopg[binary]==3.3.6"
COPY app.py /app/app.py
USER 10001
CMD ["python", "/app/app.py"]
