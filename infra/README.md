# Local infrastructure

Copy the development configuration once, then pass it explicitly because the Compose file lives under `infra/` while `.env` lives at the repository root.

```bash
cp .env.example .env
docker compose --env-file .env -f infra/docker-compose.yml up -d --build --wait mysql redis rabbitmq postgres dianping-java
```

All published service ports bind to `127.0.0.1` by default so the development credentials and unauthenticated Redis instance are not exposed to the local network. Set `HOST_BIND_ADDRESS` deliberately only when another host must connect.

For local automated login, `.env.example` sets `HMDP_DEV_RETURN_CODE=true`; `/user/code` then returns the generated code in `data` while still logging it. Set this flag to `false` outside local verification. SMTP remains optional and is configured only through the `HMDP_MAIL_*` variables.

The database initialization scripts run only when their named volumes are empty. To re-run initialization from a clean database, stop the project and deliberately remove only this project's volumes before starting it again:

```bash
docker compose --env-file .env -f infra/docker-compose.yml down --volumes
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait mysql redis rabbitmq postgres
```

`down --volumes` deletes local MySQL, Redis, RabbitMQ, and PostgreSQL data for this Compose project. Do not run it against an environment whose local data must be retained.
