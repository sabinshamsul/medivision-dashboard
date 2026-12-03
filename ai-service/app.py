import hmac
import logging
import os

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
import xgboost as xgb
import numpy as np

logger = logging.getLogger("medivision-ai")

# Only the Express backend calls this service (server-to-server), so no CORS
# middleware is installed: browsers on other sites cannot call it.
# The interactive /docs pages are disabled outside development.
_expose_docs = os.getenv("ENABLE_DOCS", "").lower() in ("1", "true", "yes")
app = FastAPI(
    title="MediVision AI Triage Service",
    docs_url="/docs" if _expose_docs else None,
    redoc_url=None,
    openapi_url="/openapi.json" if _expose_docs else None,
)

# Shared secret with the backend: /predict requires a matching X-API-Key.
# Fail closed: refuse to start without a key unless explicitly running in
# local development (ALLOW_NO_API_KEY=1).
API_KEY = os.getenv("AI_SERVICE_API_KEY")
_allow_no_key = os.getenv("ALLOW_NO_API_KEY", "").lower() in ("1", "true", "yes")
if not API_KEY:
    if not _allow_no_key:
        raise RuntimeError(
            "AI_SERVICE_API_KEY is not set. Set it (and the same value on the backend), "
            "or set ALLOW_NO_API_KEY=1 for local development only."
        )
    logger.warning("ALLOW_NO_API_KEY is set: /predict is open to anyone who can reach this service")


def require_api_key(x_api_key: str | None = Header(default=None)):
    if not API_KEY:
        return
    # Compare bytes so non-ASCII input is rejected with 401 rather than raising.
    if not (x_api_key and hmac.compare_digest(x_api_key.encode("utf-8"), API_KEY.encode("utf-8"))):
        raise HTTPException(status_code=401, detail="Invalid API key")

# Load XGBoost model from JSON (safer than pickle, no arbitrary code execution)
model = xgb.XGBClassifier()
model.load_model("ai_triage_xgboost.json")

# Feature name mapping: clean API names → model's internal feature names
FEATURE_MAP = {
    "age": "age",
    "gender": "gender",
    "spo2": "O2Saturation",
    "resp_rate": "RespiratoryRate",
    "heart_rate": "PulseRate",
    "systolic_bp": "BlooddpressurSystol",
    "diastolic_bp": "BlooddpressurDiastol",
    "pain_score": "PainGrade",
    "temperature": "Temperature",
}

# Feature order as expected by the model
MODEL_FEATURE_ORDER = list(model.get_booster().feature_names)


class PredictRequest(BaseModel):
    age: int = Field(..., ge=0, le=150)
    gender: int = Field(..., ge=0, le=1)
    systolic_bp: float = Field(..., ge=0, le=300)
    diastolic_bp: float = Field(..., ge=0, le=200)
    heart_rate: float = Field(..., ge=0, le=300)
    resp_rate: float = Field(..., ge=0, le=100)
    spo2: float = Field(..., ge=0, le=100)
    pain_score: float = Field(..., ge=0, le=10)
    temperature: float = Field(..., ge=25, le=45)


class PredictResponse(BaseModel):
    category: int
    red_risk: float
    yellow_risk: float
    green_risk: float


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/predict", response_model=PredictResponse, dependencies=[Depends(require_api_key)])
def predict(req: PredictRequest):
    try:
        # Map API field names to model feature names
        req_dict = req.model_dump()
        reverse_map = {v: k for k, v in FEATURE_MAP.items()}

        feature_values = []
        for model_feat in MODEL_FEATURE_ORDER:
            api_name = reverse_map[model_feat]
            feature_values.append(req_dict[api_name])

        features = np.array([feature_values])

        # Model classes are [0, 1, 2] → map to categories [1, 2, 3]
        raw_category = int(model.predict(features)[0])
        category = raw_category + 1  # 0→1, 1→2, 2→3

        probabilities = model.predict_proba(features)[0]
        classes = list(model.classes_)

        red_risk = float(probabilities[classes.index(0)]) * 100 if 0 in classes else 0.0
        yellow_risk = float(probabilities[classes.index(1)]) * 100 if 1 in classes else 0.0
        green_risk = float(probabilities[classes.index(2)]) * 100 if 2 in classes else 0.0

        return PredictResponse(
            category=category,
            red_risk=round(red_risk, 1),
            yellow_risk=round(yellow_risk, 1),
            green_risk=round(green_risk, 1),
        )
    except Exception:
        logger.exception("Prediction failed")
        raise HTTPException(status_code=500, detail="Prediction failed")
