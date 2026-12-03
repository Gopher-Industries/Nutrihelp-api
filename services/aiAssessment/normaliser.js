'use strict';

/**
 * Normalises whatever the AI model returns into the contract's `prediction`
 * block (FE-06).
 *
 * The audit for FE-06 found the model's output is not consistent today:
 *   - confidence arrives as 0-1 (0.798) or 0-100 (79.8)
 *   - `diabetes` arrives as a boolean, a number or a sentence
 *     ("Potential diabetes risk signal detected")
 *   - `medical_report` arrives as an object or a one-item array
 *   - there is no model version
 * The screen must never deal with that, so every variant is handled here and
 * anything the normaliser cannot interpret becomes `null` plus a warning,
 * never a guess.
 *
 * Confirmed with the AI team:
 *   - scores are 0-1. For diabetes the score is the probability of the
 *     POSITIVE class, so for a negative result the confidence shown is
 *     1 - score (a negative with score 0.10 is 90% confidence, not 10%).
 *   - the AI service can answer 200 with its own rule-based estimate when one
 *     model fails. Each prediction carries a `source` so the screen can tell
 *     model output from an estimate.
 *   - an empty report is not a result: it becomes the fallback.
 */

const BMI_BANDS = [
  { max: 18.5, code: 'underweight', label: 'Underweight' },
  { max: 25, code: 'healthy', label: 'Healthy weight' },
  { max: 30, code: 'overweight', label: 'Overweight' },
  { max: 35, code: 'obese_1', label: 'Obesity class I' },
  { max: 40, code: 'obese_2', label: 'Obesity class II' },
  { max: Infinity, code: 'obese_3', label: 'Obesity class III' },
];

const MODEL_LABEL_TO_CODE = {
  Insufficient_Weight: 'underweight',
  Normal_Weight: 'healthy',
  Overweight_Level_I: 'overweight',
  Overweight_Level_II: 'overweight',
  Obesity_Type_I: 'obese_1',
  Obesity_Type_II: 'obese_2',
  Obesity_Type_III: 'obese_3',
};

const CODE_TO_LABEL = Object.fromEntries(BMI_BANDS.map((b) => [b.code, b.label]));

// Exact answers the AI service may send for the diabetes flag.
const POSITIVE_WORDS = ['true', 'yes', 'y', 'positive', 'detected', '1'];
const NEGATIVE_WORDS = ['false', 'no', 'n', 'negative', 'not detected', '0', 'no risk', 'none'];

// Checked FIRST: phrases that mean the model could not decide. Without this,
// "could not determine" would be read as a negative because it contains "not".
const UNKNOWN_PATTERN =
  /\b(could not|couldn't|cannot|can't|unable|not able|unknown|undetermined|indeterminate|inconclusive|uncertain|unclear|not available|unavailable|insufficient|error|n\/a|maybe|possibly)\b/;

// A negation directly in front of a positive term, e.g. "not detected",
// "no diabetes risk signal detected", "not elevated".
const NEGATIVE_PATTERN =
  /\bnot (detected|elevated|positive|present|at risk|diabetic)\b|\bno\b.*\b(risk|signal|diabetes|indication)\b|\bnegative\b/;

const POSITIVE_PATTERN = /\b(detected|elevated|positive|present|at risk)\b/;

function readThresholds(env = process.env) {
  const confidence = Number(env.AI_ASSESSMENT_CONFIDENCE_THRESHOLD);
  const [moderate, high] = String(env.AI_ASSESSMENT_DIABETES_RISK_THRESHOLDS || '')
    .split(',')
    .map(Number);
  return {
    confidence: confidence > 0 && confidence < 1 ? confidence : 0.6,
    // Placeholder cut-offs, to be confirmed with the T2D model owner.
    diabetesModerate: moderate > 0 && moderate < 1 ? moderate : 0.3,
    diabetesHigh: high > 0 && high < 1 ? high : 0.6,
  };
}

function round(value, dp) {
  const f = 10 ** dp;
  return Math.round(value * f) / f;
}

function computeBmi(inputs) {
  const m = inputs.heightCm / 100;
  return round(inputs.weightKg / (m * m), 1);
}

function bmiCategory(bmi) {
  return BMI_BANDS.find((band) => bmi < band.max);
}

/** 0-1 stays, 1-100 is treated as a percentage, anything else is unusable. */
function toUnitInterval(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n <= 1) return round(n, 3);
  if (n <= 100) return round(n / 100, 3);
  return null;
}

/**
 * Read the diabetes flag: true, false, or null when it cannot be read safely.
 * Anything not clearly positive or clearly negative stays null (unknown) so it
 * is never shown as a negative result.
 */
function toPositive(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : null;
  if (typeof value !== 'string') return null;
  const s = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return null;
  if (NEGATIVE_WORDS.includes(s)) return false;
  if (POSITIVE_WORDS.includes(s)) return true;
  if (UNKNOWN_PATTERN.test(s)) return null;
  if (NEGATIVE_PATTERN.test(s)) return false;
  if (POSITIVE_PATTERN.test(s)) return true;
  return null;
}

const MODEL_SOURCE_WORDS = ['model', 'ai_model', 'ml', 'ml_model', 'classifier'];
const ESTIMATE_SOURCE_WORDS = [
  'rule', 'rules', 'rule_based', 'rule-based', 'rules_engine', 'fallback',
  'estimate', 'heuristic', 'backend_estimate', 'local_estimate',
];

/** Where one prediction came from, as reported by the AI service. */
function itemSource(raw) {
  if (!raw || typeof raw !== 'object') return 'unlabelled';
  const value = raw.source ?? raw.prediction_source ?? raw.predictionSource ?? raw.method;
  if (value === undefined || value === null || value === '') return 'unlabelled';
  const s = String(value).trim().toLowerCase();
  if (MODEL_SOURCE_WORDS.includes(s)) return 'ai_model';
  if (ESTIMATE_SOURCE_WORDS.includes(s) || /rule|fallback|estimat|heuristic/.test(s)) return 'ai_service_estimate';
  return 'unlabelled';
}

function riskLevelFromProbability(probability, thresholds) {
  if (probability === null) return null;
  if (probability >= thresholds.diabetesHigh) return 'high';
  if (probability >= thresholds.diabetesModerate) return 'moderate';
  return 'low';
}

/** Pull the report object out of the known payload shapes. */
function extractReport(payload) {
  const body = payload && (payload.data || payload);
  let report = body && (body.medical_report || body.medicalReport || body.report);
  if (Array.isArray(report)) report = report[0];
  return report && typeof report === 'object' ? report : null;
}

function extractModel(payload, report) {
  const body = (payload && (payload.data || payload)) || {};
  const version = body.model_version || body.modelVersion || report.model_version || report.modelVersion;
  const name = body.model_name || body.modelName || report.model_name || report.modelName;
  return {
    name: name ? String(name) : 'nutrihelp-medical-report',
    version: version ? String(version) : 'unversioned',
  };
}

/**
 * Build the prediction block for an AI model response.
 *
 * @param {object} payload  raw model payload (body.medical_report etc.)
 * @param {object} inputs   validated contract inputs
 * @param {object} [thresholds]
 * @returns {{ prediction: object, model: object, warnings: string[] } | null}
 *          null when the payload holds no usable report, or the report is empty
 */
function normaliseModelPayload(payload, inputs, thresholds = readThresholds()) {
  const report = extractReport(payload);
  if (!report) return null;

  const warnings = [];
  const bmi = computeBmi(inputs);
  const bmiBand = bmiCategory(bmi);

  // Weight category
  const obesity = report.obesity_prediction || report.obesityPrediction || null;
  const modelLabel = obesity && (obesity.obesity_level || obesity.obesityLevel);
  const modelCode = modelLabel ? MODEL_LABEL_TO_CODE[modelLabel] : null;
  let weightCategory;
  if (modelCode) {
    weightCategory = {
      code: modelCode,
      label: CODE_TO_LABEL[modelCode],
      modelLabel: String(modelLabel),
      confidence: toUnitInterval(obesity.confidence),
      agreesWithBmi: modelCode === bmiBand.code,
      source: itemSource(obesity),
    };
    if (!weightCategory.agreesWithBmi) warnings.push('model_disagrees_with_bmi');
  } else {
    warnings.push('weight_prediction_missing');
    weightCategory = {
      code: bmiBand.code,
      label: bmiBand.label,
      modelLabel: null,
      confidence: null,
      agreesWithBmi: null,
      source: 'backend_bmi',
    };
  }

  // Diabetes. The model's score is P(positive class), 0-1.
  const rawDiabetes = report.diabetes_prediction || report.diabetesPrediction || null;
  let diabetes = null;
  if (rawDiabetes && typeof rawDiabetes === 'object') {
    const probability = toUnitInterval(
      rawDiabetes.probability ??
        rawDiabetes.risk_probability ??
        rawDiabetes.riskProbability ??
        rawDiabetes.score ??
        rawDiabetes.confidence
    );
    const rawFlag = rawDiabetes.diabetes ?? rawDiabetes.positive;
    const flagSent = rawFlag !== undefined && rawFlag !== null && rawFlag !== '';
    // A flag we cannot read stays unknown (null); it is never shown as negative,
    // and is not overridden by the score. Only when no flag is sent at all is
    // the result read from the positive-class score.
    let positive = flagSent ? toPositive(rawFlag) : null;
    if (!flagSent && probability !== null) positive = probability >= 0.5;

    // Confidence in the result actually shown, not in the positive class.
    let confidence = null;
    if (probability !== null && positive !== null) {
      confidence = round(positive ? probability : 1 - probability, 3);
    }

    diabetes = {
      positive,
      riskLevel: riskLevelFromProbability(probability, thresholds),
      probability,
      confidence,
      source: itemSource(rawDiabetes),
    };
    if (probability === null) warnings.push('probability_unavailable');
    if (diabetes.positive === null && probability === null) {
      diabetes = null;
      warnings.push('diabetes_prediction_missing');
    }
  } else {
    warnings.push('diabetes_prediction_missing');
  }

  // An empty report (nothing from either model) is not a result.
  if (!modelCode && !diabetes) return null;

  const itemSources = [modelCode ? weightCategory.source : null, diabetes ? diabetes.source : null].filter(Boolean);
  if (itemSources.includes('ai_service_estimate')) warnings.push('ai_service_estimate');
  if (itemSources.includes('unlabelled')) warnings.push('source_unlabelled');
  const anyFromModel = itemSources.some((source) => source === 'ai_model' || source === 'unlabelled');

  const confidences = [weightCategory.confidence, diabetes && diabetes.confidence].filter((c) => c !== null && c !== undefined);
  const lowConfidence = confidences.some((c) => c < thresholds.confidence);
  if (lowConfidence) warnings.push('low_confidence');
  const anyEstimate = itemSources.some((source) => source !== 'ai_model');

  return {
    prediction: {
      status: 'available',
      source: anyFromModel ? 'ai_model' : 'fallback_estimate',
      uncertain: lowConfidence || confidences.length === 0 || anyEstimate,
      bmi,
      weightCategory,
      diabetes,
    },
    model: extractModel(payload, report),
    warnings,
  };
}

/**
 * Prediction block when the model could not be used. Only facts the backend
 * can compute exactly (BMI) are returned; no diabetes estimate is invented.
 */
function buildFallbackPrediction(inputs) {
  const bmi = computeBmi(inputs);
  const band = bmiCategory(bmi);
  return {
    status: 'unavailable',
    source: 'fallback_estimate',
    uncertain: true,
    bmi,
    weightCategory: {
      code: band.code,
      label: band.label,
      modelLabel: null,
      confidence: null,
      agreesWithBmi: null,
      source: 'backend_bmi',
    },
    diabetes: null,
  };
}

module.exports = {
  readThresholds,
  computeBmi,
  bmiCategory,
  toUnitInterval,
  toPositive,
  riskLevelFromProbability,
  itemSource,
  extractReport,
  normaliseModelPayload,
  buildFallbackPrediction,
};
