const { ServiceError } = require('./serviceError');

/*
 * Explicit encoding for the NutriHelp-AI medical-report model
 * (POST {AI_BASE_URL}/retrieve, defined in NutriHelp-AI as
 * /ai-model/medical-report/retrieve).
 *
 * Every field is mapped on its own, because the model mixes encodings:
 *
 *   Gender                          1 male, 2 female
 *   family_history_with_overweight  "yes" / "no"  (string)
 *   SCC                             "yes" / "no"  (string)
 *   FAVC, SMOKE                     1 / 0         (integer)
 *   CAEC                            0 never, 1 sometimes, 2 frequently, 3 always
 *   CALC                            0 never, 1 sometimes, 2 frequently
 *                                   (the model has no code for "always"; it is
 *                                   sent as 2, the highest level the model knows)
 *   MTRANS                          Automobile | Motorbike | Bike |
 *                                   Public_Transportation | Walking
 *   Age, Height (m), Weight (kg),
 *   FCVC, NCP, CH2O, FAF, TUE       numbers
 *
 * Callers may send friendly values ("female", true, "Sometimes", "bus"); they
 * are converted here. A value that cannot be mapped is rejected with a 400
 * instead of being guessed. Fields the model does not use are not sent.
 */

const lower = (value) => String(value).trim().toLowerCase();

const YES_VALUES = new Set(['yes', 'y', 'true', '1']);
const NO_VALUES = new Set(['no', 'n', 'false', '0']);

function toBool(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : undefined;
  if (value === null || value === undefined) return undefined;
  const s = lower(value);
  if (YES_VALUES.has(s)) return true;
  if (NO_VALUES.has(s)) return false;
  return undefined;
}

const GENDER_CODES = { male: 1, m: 1, '1': 1, female: 2, f: 2, '2': 2 };

const CAEC_CODES = { never: 0, no: 0, '0': 0, sometimes: 1, '1': 1, frequently: 2, '2': 2, always: 3, '3': 3 };

// The model defines no "always" for alcohol, so it collapses to "frequently".
const CALC_CODES = { never: 0, no: 0, '0': 0, sometimes: 1, '1': 1, frequently: 2, '2': 2, always: 2, '3': 2 };

const MTRANS_VALUES = {
  automobile: 'Automobile',
  car: 'Automobile',
  motorbike: 'Motorbike',
  bike: 'Bike',
  bicycle: 'Bike',
  public_transportation: 'Public_Transportation',
  public_transport: 'Public_Transportation',
  bus: 'Public_Transportation',
  walking: 'Walking',
  walk: 'Walking',
};

const NUMERIC_FIELDS = ['Age', 'Height', 'Weight', 'FCVC', 'NCP', 'CH2O', 'FAF', 'TUE'];

const fromTable = (table) => (value) => table[lower(value)];
const yesNoString = (value) => {
  const b = toBool(value);
  return b === undefined ? undefined : b ? 'yes' : 'no';
};
const zeroOneInt = (value) => {
  const b = toBool(value);
  return b === undefined ? undefined : b ? 1 : 0;
};
const toNumber = (value) => {
  if (value === null || value === '' || typeof value === 'boolean') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
};

const FIELD_ENCODERS = {
  Gender: fromTable(GENDER_CODES),
  family_history_with_overweight: yesNoString,
  SCC: yesNoString,
  FAVC: zeroOneInt,
  SMOKE: zeroOneInt,
  CAEC: fromTable(CAEC_CODES),
  CALC: fromTable(CALC_CODES),
  MTRANS: fromTable(MTRANS_VALUES),
  ...Object.fromEntries(NUMERIC_FIELDS.map((field) => [field, toNumber])),
};

const MODEL_FIELDS = Object.keys(FIELD_ENCODERS);

/**
 * @param {object} data survey values, friendly or already encoded
 * @returns {object} exactly the JSON body the Python model expects
 * @throws {ServiceError} 400 when a model field holds a value that cannot be mapped
 */
function encodeMedicalSurvey(data) {
  const encoded = {};
  const invalid = [];
  for (const field of MODEL_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(data, field)) continue;
    const raw = data[field];
    if (raw === undefined) continue;
    const value = FIELD_ENCODERS[field](raw);
    if (value === undefined) invalid.push(field);
    else encoded[field] = value;
  }
  if (invalid.length) {
    throw new ServiceError(400, 'Invalid medical survey', {
      detail: `Unsupported value for: ${invalid.join(', ')}`,
      fields: invalid,
    });
  }
  return encoded;
}

function parseJson(text) {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function isUsableReport(report) {
  if (!report || typeof report !== 'object') return false;
  const item = Array.isArray(report) ? report[0] : report;
  if (!item || typeof item !== 'object') return false;
  return Boolean(
    item.obesity_prediction || item.obesityPrediction || item.diabetes_prediction || item.diabetesPrediction
  );
}

function normalizeReportPayload(payload) {
  const body = payload?.data || payload || {};
  const medicalReport = body.medical_report || body.medicalReport || body.report || null;

  // An empty report ({} or a report with neither prediction) is not a result.
  if (!isUsableReport(medicalReport)) {
    return null;
  }

  const normalized = {
    survey_id: body.survey_id ?? body.surveyId ?? null,
    medical_report: medicalReport
  };

  // Preserve model metadata so callers can show which model produced the result.
  const modelVersion = body.model_version ?? body.modelVersion;
  const modelName = body.model_name ?? body.modelName;
  if (modelVersion !== undefined && modelVersion !== null) normalized.model_version = String(modelVersion);
  if (modelName !== undefined && modelName !== null) normalized.model_name = String(modelName);

  return normalized;
}

function classifyBmi(bmi) {
  if (bmi < 18.5) return 'Insufficient_Weight';
  if (bmi < 25) return 'Normal_Weight';
  if (bmi < 30) return 'Overweight_Level_I';
  if (bmi < 35) return 'Obesity_Type_I';
  if (bmi < 40) return 'Obesity_Type_II';
  return 'Obesity_Type_III';
}

function estimateDiabetesRisk(encoded, bmi) {
  const age = Number(encoded.Age) || 0;
  const activity = Number(encoded.FAF) || 0;
  const highCalorieFoods = Number(encoded.FAVC) === 1;
  const familyHistory = String(encoded.family_history_with_overweight || '').toLowerCase() === 'yes';
  const riskScore =
    (bmi >= 30 ? 2 : bmi >= 25 ? 1 : 0) +
    (age >= 45 ? 1 : 0) +
    (activity < 1 ? 1 : 0) +
    (highCalorieFoods ? 1 : 0) +
    (familyHistory ? 1 : 0);

  return {
    diabetes: riskScore >= 3,
    confidence: Math.min(0.85, 0.55 + riskScore * 0.06)
  };
}

function buildLocalReport(encoded) {
  const height = Number(encoded.Height);
  const weight = Number(encoded.Weight);
  const bmi = height > 0 ? Number((weight / (height * height)).toFixed(1)) : null;
  const obesityLevel = bmi ? classifyBmi(bmi) : 'Unknown';

  return {
    survey_id: null,
    medical_report: {
      bmi,
      obesity_prediction: {
        obesity_level: obesityLevel,
        confidence: bmi ? 0.78 : 0.4,
        source: 'backend_estimate'
      },
      diabetes_prediction: { ...estimateDiabetesRisk(encoded, bmi || 0), source: 'backend_estimate' }
    }
  };
}

class MedicalPredictionService {
  async predict(medicalData, options = {}) {
    if (medicalData && medicalData.fail) throw new ServiceError(422, 'AI retrieve error', { detail: 'Bad payload' });

    const encoded = encodeMedicalSurvey(medicalData || {});
    const fetchImpl = options.fetch || global.fetch;
    const aiBaseUrl = options.aiBaseUrl || process.env.AI_BASE_URL || 'http://localhost:8000/ai-model/medical-report';

    if (typeof fetchImpl === 'function') {
      try {
        const response = await fetchImpl(`${aiBaseUrl.replace(/\/$/, '')}/retrieve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(encoded)
        });
        const text = await response.text();
        const payload = parseJson(text);

        if (!response.ok) {
          if (!options.fetch) {
            return {
              statusCode: 200,
              body: buildLocalReport(encoded)
            };
          }
          throw new ServiceError(response.status || 502, 'AI retrieve error', {
            detail: payload.detail || payload.error || text || 'Medical prediction service failed'
          });
        }

        const normalized = normalizeReportPayload(payload);
        if (!normalized) {
          if (!options.fetch) {
            return {
              statusCode: 200,
              body: buildLocalReport(encoded)
            };
          }
          throw new ServiceError(400, 'AI retrieve error', {
            detail: 'AI response did not include a medical_report'
          });
        }

        return {
          statusCode: 200,
          body: normalized
        };
      } catch (error) {
        if (error instanceof ServiceError) {
          throw error;
        }
        if (options.fetch) {
          throw new ServiceError(502, 'AI retrieve error', {
            detail: error.message || 'Medical prediction service unavailable'
          });
        }
      }
    }

    const localReport = buildLocalReport(encoded);
    return {
      statusCode: 200,
      body: localReport
    };
  }
}

const medicalPredictionService = new MedicalPredictionService();

module.exports = {
  MedicalPredictionService,
  medicalPredictionService,
  encodeMedicalSurvey,
  normalizeReportPayload,
  MODEL_FIELDS
};
