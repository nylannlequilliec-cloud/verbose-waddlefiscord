# Image du serveur Fiscord : compilation Rust puis image légère.
FROM rust:1-slim AS build
WORKDIR /src
COPY Cargo.lock server/Cargo.lock
COPY server/Cargo.toml server/Cargo.toml
COPY server/src server/src
COPY server/migrations server/migrations
RUN cd server && cargo build --release

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/server/target/release/fiscord-server /usr/local/bin/fiscord-server
ENV FISCORD_ADDR=0.0.0.0:8080
EXPOSE 8080
USER nobody
CMD ["fiscord-server"]
