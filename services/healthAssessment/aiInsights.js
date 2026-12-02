'use strict';

/**
 * AI layer for the Health Assessment (FE-04).
 *
 * Two independent AI calls, each with its own timeout and fallback:
 *
 *  1. Model predictions: the NutriHelp medical-report model (obesity level and
 *     diabetes classification) via the FE-06 prediction gateway, the single
 *     agreed prediction path, so FE-04 and FE-06 give the same meanings.
 *  2. Narrative: a short, personalised summary written by an external LLM
 *     (Groq, then Gemini if a paid-tier key is confirmed). The prompt holds no
 *     identifiers and no free text, but it IS health information: age band,
 *     goal, BMI and BMI category, diabetes screening level, domain scores, the
 *     top risk and action titles, and calorie and water targets (see
 *     buildNarrativeFacts). It is only sent when the user agreed to an
 *     external AI summary; otherwise a template summary is written locally.
 *
 * Neither call can fail the assessment. If the model is unreachable the result
 * says so (`available: false`) and the rules engine carries the assessment; if
 * the LLM is unavailable a deterministic summary is written instead. The
 * frontend shows which path was used, so the user is never told "AI" did
 * something it did not.
 */

const logger = require('../../utils/logger');
const { createGateway } = require('../aiAssessment/gateway');
const { toContractInputs } = require('./questionnaire');
const { DOMAIN_LABELS } = require('./scoringEngine');

const NARRATIVE_TIMEOUT_MS = Number(process.env.HEALTH_ASSESSMENT_NARRATIVE_TIMEOUT_MS) || 12000;

const OBESITY_LABELS = {
  Insufficient_Weight: 'Insufficient weight',
  Normal_Weight: 'Normal weight',
  Overweight_Level_I: 'Overweight (level I)',
  Overweight_Level_II: 'Overweight (level II)',
  Obesity_Type_I: 'Obesity (type I)',
  Obesity_Type_II: 'Obesity (type II)',
  Obesity_Type_III: 'Obesity (type III)',
};

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 0-1 to a whole percentage; missing stays null, a genuine 0 stays 0. */
function toPercent(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round((n <= 1 ? n : n / 100) * 100);
}

// ---------------------------------------------------------------------------
// Model predictions: one path, shared with FE-06
// ---------------------------------------------------------------------------

/**
 * FE-04 does not call the AI model itself. It uses the FE-06 prediction
 * gateway in-process (no extra HTTP hop), so both screens share one feature
 * encoding, one meaning for confidence and probability, the same source
 * labels, the same fallback and the same circuit breaker and metrics.
 *
 * This function only translates the FE-06 contract result into the shape
 * the FE-04 results screen uses, and adds FE-04's agreement checks against
 * its own scoring engine.
 */
const NOOP_MONITOR = { isCircuitOpen: () => false, record: () => {}, recordCircuit: () => {} };

function resolveGateway(deps) {
  if (deps.gateway) return deps.gateway;
  if (deps.predictionService || deps.fetch) {
    // Tests inject a prediction service / fetch; keep them off the shared monitor.
    return createGateway({
      predictionService: deps.predictionService,
      fetch: deps.fetch,
      monitor: deps.monitor || NOOP_MONITOR,
    });
  }
  return defaultGateway();
}

let sharedGateway;
function defaultGateway() {
  if (!sharedGateway) sharedGateway = createGateway();
  return sharedGateway;
}

/**
 * Translate an FE-06 contract `data` block into the FE-04 `ai.model` block.
 * Unknown values stay unknown (null); nothing is turned into a negative.
 */
function fromContract(data, engineResult) {
  const { prediction, model, explainability } = data;

  if (!prediction || prediction.status !== 'available') {
    return {
      available: false,
      source: 'rules_engine',
      reason: 'AI model unavailable',
      warnings: explainability?.warnings || [],
    };
  }

  const engineBmiKey = engineResult.body.bmiCategory.key;
  const wc = prediction.weightCategory;
  // A weight category computed by the backend from BMI is not a model result.
  const obesity = wc && wc.source !== 'backend_bmi' && wc.modelLabel
    ? {
      level: wc.modelLabel,
      label: OBESITY_LABELS[wc.modelLabel] || wc.label,
      confidence: toPercent(wc.confidence),
      source: wc.source,
      agreesWithBmi: wc.code === engineBmiKey,
    }
    : null;

  const d = prediction.diabetes;
  const engineFlagsRisk = engineResult.diabetesRisk.level.key !== 'low';
  const diabetes = d
    ? {
      positive: d.positive, // true | false | null (unknown is never shown as negative)
      probability: toPercent(d.probability),
      confidence: toPercent(d.confidence),
      riskLevel: d.riskLevel,
      source: d.source,
      agreesWithScreening: typeof d.positive === 'boolean' ? d.positive === engineFlagsRisk : null,
    }
    : null;

  if (!obesity && !diabetes) {
    return { available: false, source: 'rules_engine', reason: 'AI model returned no usable prediction', warnings: explainability?.warnings || [] };
  }

  const sources = [obesity?.source, diabetes?.source].filter(Boolean);
  return {
    available: true,
    source: 'nutrihelp_ai_model',
    model: 'NutriHelp medical-report model',
    modelVersion: model && model.version && model.version !== 'unversioned' ? model.version : null,
    includesEstimate: sources.some((source) => source !== 'ai_model') || (diabetes !== null && diabetes.positive === null),
    uncertain: Boolean(prediction.uncertain),
    warnings: explainability?.warnings || [],
    contractVersion: explainability?.contractVersion || null,
    obesity,
    diabetes,
  };
}

/**
 * Ask the NutriHelp AI model for predictions through the FE-06 gateway.
 * Never throws: a gateway problem becomes `available: false`.
 */
async function getModelPredictions(answers, engineResult, deps = {}) {
  try {
    const gateway = resolveGateway(deps);
    const data = await gateway.predict(toContractInputs(answers), { userId: deps.userId });
    return fromContract(data, engineResult);
  } catch (error) {
    logger.warn('Health assessment: AI prediction gateway failed, using rules engine only', { reason: error.message });
    return { available: false, source: 'rules_engine', reason: 'AI model unavailable', warnings: [] };
  }
}

// ---------------------------------------------------------------------------
// Narrative
// ---------------------------------------------------------------------------

const NARRATIVE_SYSTEM_PROMPT = `You are a warm, evidence-based Australian accredited practising dietitian.
You write a short personalised summary of a wellbeing screening for the person who completed it.
Rules:
- Address the person as "you". Plain English, encouraging, never alarming or judgemental.
- Use ONLY the facts provided. Do not invent numbers, diagnoses or conditions.
- Never diagnose. If a risk is high, recommend seeing a GP.
- Respond with ONLY valid JSON: {"headline": string (max 12 words), "summary": string (2-3 sentences, max 70 words), "motivation": string (1 sentence)}`;

function buildNarrativeFacts(engineResult, answers) {
  const { overall, body, targets, diabetesRisk, domains, riskFlags, recommendations } = engineResult;
  return {
    goal: answers.primaryGoal,
    ageBand: `${Math.floor(answers.age / 10) * 10}s`,
    overallScore: overall.score,
    overallBand: overall.band.label,
    bmi: body.bmi,
    bmiCategory: body.bmiCategory.label,
    diabetesScreening: diabetesRisk.level.label,
    domainScores: Object.fromEntries(domains.map((d) => [d.label, d.score])),
    topRisks: riskFlags.slice(0, 3).map((f) => f.title),
    topActions: recommendations.slice(0, 3).map((r) => r.title),
    dailyCalories: targets.calories,
    dailyWaterLitres: targets.waterLitres,
  };
}

function templateNarrative(engineResult) {
  const { overall, domains, recommendations } = engineResult;
  const sorted = [...domains].sort((a, b) => b.score - a.score);
  const best = sorted[0];
  const weakest = sorted[sorted.length - 1];
  const firstAction = recommendations[0];

  const headline = {
    excellent: 'You have an excellent health foundation',
    good: 'You are in good shape with room to grow',
    fair: 'A solid start with clear areas to improve',
    attention: 'A few changes could make a big difference',
    priority: 'Now is a great time to prioritise your health',
  }[overall.band.key];

  return {
    headline,
    summary:
      `Your overall wellness score is ${overall.score} out of 100. ` +
      `Your strongest area is ${best.label.toLowerCase()} (${best.score}), ` +
      `while ${weakest.label.toLowerCase()} (${weakest.score}) offers the biggest opportunity. ` +
      (firstAction ? `Start with this: ${firstAction.title.toLowerCase()}.` : ''),
    motivation: 'Small, consistent changes add up. Reassess in 4 to 6 weeks to see your progress.',
    source: 'template',
  };
}

function parseNarrative(text) {
  const match = String(text || '').replace(/```json|```/gi, '').match(/\{[\s\S]*\}/);
  if (!match) throw new Error('No JSON in narrative response');
  const parsed = JSON.parse(match[0]);
  const clean = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const narrative = {
    headline: clean(parsed.headline, 120),
    summary: clean(parsed.summary, 600),
    motivation: clean(parsed.motivation, 240),
  };
  if (!narrative.headline || !narrative.summary) throw new Error('Narrative missing fields');
  return narrative;
}

async function callGroq(userMessage) {
  const Groq = require('groq-sdk');
  const groq = new Groq({ apiKey: process.env.GROQ_API_KEY, timeout: NARRATIVE_TIMEOUT_MS });
  const response = await groq.chat.completions.create({
    model: process.env.HEALTH_ASSESSMENT_GROQ_MODEL || 'llama-3.3-70b-versatile',
    temperature: 0.4,
    max_tokens: 300,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: NARRATIVE_SYSTEM_PROMPT },
      { role: 'user', content: userMessage },
    ],
  });
  return { text: response.choices[0]?.message?.content, model: 'groq' };
}

async function callGemini(userMessage) {
  const { GoogleGenerativeAI } = require('@google/generative-ai');
  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const model = genAI.getGenerativeModel({
    model: process.env.HEALTH_ASSESSMENT_GEMINI_MODEL || 'gemini-2.5-flash',
    systemInstruction: NARRATIVE_SYSTEM_PROMPT,
  });
  const result = await model.generateContent(userMessage);
  return { text: result.response.text(), model: 'gemini' };
}

/**
 * Gemini's unpaid tier lets Google use submitted content to improve its
 * products, so Gemini is only used when the key is confirmed to be on a paid
 * plan (HEALTH_ASSESSMENT_GEMINI_PAID_TIER=true). Groq does not train on API
 * data.
 */
function defaultProviders(env = process.env) {
  return [
    env.GROQ_API_KEY && callGroq,
    env.GEMINI_API_KEY && String(env.HEALTH_ASSESSMENT_GEMINI_PAID_TIER).toLowerCase() === 'true' && callGemini,
  ].filter(Boolean);
}

/**
 * @param {object} engineResult
 * @param {object} answers
 * @param {object} [deps]
 * @param {boolean} [deps.allowExternalAi=true] false when the user declined an
 *        external AI summary; nothing is sent to any provider.
 */
async function getNarrative(engineResult, answers, deps = {}) {
  if (deps.allowExternalAi === false) return templateNarrative(engineResult);

  const providers = deps.narrativeProviders || defaultProviders();

  if (!providers.length) return templateNarrative(engineResult);

  const userMessage = `Screening results:\n${JSON.stringify(buildNarrativeFacts(engineResult, answers), null, 2)}`;

  for (const provider of providers) {
    try {
      const { text, model } = await withTimeout(provider(userMessage), NARRATIVE_TIMEOUT_MS, 'Narrative');
      return { ...parseNarrative(text), source: 'llm', model };
    } catch (error) {
      logger.warn('Health assessment narrative provider failed', { reason: error.message });
    }
  }
  return templateNarrative(engineResult);
}

module.exports = {
  getModelPredictions,
  getNarrative,
  templateNarrative,
  parseNarrative,
  buildNarrativeFacts,
  fromContract,
  defaultProviders,
  toPercent,
  DOMAIN_LABELS,
};
