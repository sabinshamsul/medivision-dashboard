---
title: MediVision AI Triage Service
emoji: 🏥
colorFrom: blue
colorTo: red
sdk: docker
app_port: 7860
---

# MediVision AI Triage Service

XGBoost-based triage prediction microservice for the MediVision Emergency Department Dashboard.

## API

**POST /predict** — Predict triage category with risk probabilities

**GET /health** — Health check

## Configuration

| Variable | Required | Purpose |
|---|---|---|
| `AI_SERVICE_API_KEY` | Yes | Shared secret. The backend must send the same value (its own `AI_SERVICE_API_KEY`) in the `X-API-Key` header. The service refuses to start without it. |
| `ALLOW_NO_API_KEY` | No | Set to `1` for local development only, to run without a key. |
| `ENABLE_DOCS` | No | Set to `1` to expose the interactive `/docs` and `/openapi.json` pages. |
