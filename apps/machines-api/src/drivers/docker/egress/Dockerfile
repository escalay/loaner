# The egress gateway: one HTTP proxy socket per machine, deciding with the same policy code the API uses. Its context
# is src/drivers/, so policy.ts comes along. Node runs the TypeScript as it is (type stripping).
FROM node:24-alpine
WORKDIR /app
COPY policy.ts ./policy.ts
COPY docker/egress/egress.ts ./docker/egress/egress.ts
LABEL machines-api.image=egress
USER root
CMD ["node", "docker/egress/egress.ts"]
