# The tile tools, at fixed versions: debian:trixie of 2026-11-23.
FROM debian@sha256:3cda3ca472ce45507a5109c6a3907093e24d9ae67d55954c9a07a45665dafba2
RUN apt-get update \
 && apt-get install -y --no-install-recommends tippecanoe=2.53.0-1 \
 && rm -rf /var/lib/apt/lists/*
