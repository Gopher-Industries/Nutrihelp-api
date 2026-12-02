/**
 * FE-04 AI Health Assessment: engine, validator, AI layer and service tests.
 * Runs offline: no database, AI server or LLM key is needed.
 */
const { expect } = require('chai');

const engine = require('../../services/healthAssessment/scoringEngine');
const ai = require('../../services/healthAssessment/aiInsights');
const { getQuestionnaire, toContractInputs, toPlanSurvey, QUESTIONS } = require('../../services/healthAssessment/questionnaire');
const { validateSubmission } = require('../../validators/healthAssessmentValidator');
const { createHealthAssessmentService, buildComparison } = require('../../services/healthAssessmentService');

const healthyAnswers = () => ({
  gender: 'female',
  age: 30,
  heightCm: 165,
  weightKg: 60,
  waistCm: 72,
  vegetableFrequency: 3,
  mainMeals: 3,
  snacking: 'Sometimes',
  highCalorieFoods: false,
  waterIntake: 3,
  monitorsCalories: true,
  sleepHours: 8,
  stressLevel: 2,
  smoker: false,
  alcohol: 'Sometimes',
  screenTime: 0,
  activityFrequency: 3,
  transport: 'Walking',
  familyHistoryOverweight: false,
  familyHistoryDiabetes: false,
  highBloodGlucose: false,
  bloodPressureMedication: false,
  primaryGoal: 'maintain',
  daysPerWeek: 4,
  workoutPlace: 'home',
});

const highRiskAnswers = () => ({
  ...healthyAnswers(),
  gender: 'male',
  age: 58,
  heightCm: 175,
  weightKg: 110,
  waistCm: 115,
  vegetableFrequency: 1,
  mainMeals: 2,
  snacking: 'Always',
  highCalorieFoods: true,
  waterIntake: 1,
  monitorsCalories: false,
  sleepHours: 5,
  stressLevel: 5,
  smoker: true,
  alcohol: 'Always',
  screenTime: 2,
  activityFrequency: 0,
  transport: 'Automobile',
  familyHistoryOverweight: true,
  familyHistoryDiabetes: true,
  highBloodGlucose: true,
  bloodPressureMedication: true,
  primaryGoal: 'lose_weight',
  workoutPlace: 'gym',
});

describe('FE-04 Health assessment', () => {
  describe('questionnaire', () => {
    it('exposes versioned sections with unique question ids', () => {
      const q = getQuestionnaire();
      expect(q.version).to.match(/^\d+\.\d+\.\d+$/);
      expect(q.sections).to.have.length.greaterThan(3);
      const ids = QUESTIONS.map((x) => x.id);
      expect(new Set(ids).size).to.equal(ids.length);
      expect(q.disclaimer).to.match(/not a medical diagnosis/);
    });

    it('maps answers onto the FE-06 contract inputs, which pass contract validation', () => {
      const { requestSchema } = require('../../services/aiAssessment/schemas');
      for (const answers of [healthyAnswers(), highRiskAnswers()]) {
        const inputs = toContractInputs(answers);
        const { error } = requestSchema.validate({ inputs });
        expect(error, error && error.message).to.equal(undefined);
      }
      expect(toContractInputs(healthyAnswers())).to.include({
        sex: 'female', ageYears: 30, heightCm: 165, weightKg: 60, snackingFrequency: 'sometimes',
        alcoholFrequency: 'sometimes', vegetableFrequency: 'always', transport: 'walking',
      });
    });

    it('lands every answer band on the same model code it had before', () => {
      const { toModelFeatures } = require('../../services/aiAssessment/featureMapper');
      const base = healthyAnswers();
      const codes = (patch) => toModelFeatures(toContractInputs({ ...base, ...patch }));
      expect([1, 2, 3].map((v) => codes({ waterIntake: v }).CH2O)).to.deep.equal([1, 2, 3]);
      expect([0, 1, 2, 3].map((v) => codes({ activityFrequency: v }).FAF)).to.deep.equal([0, 1, 2, 3]);
      expect([0, 1, 2].map((v) => codes({ screenTime: v }).TUE)).to.deep.equal([0, 1, 2]);
      expect([1, 2, 3].map((v) => codes({ vegetableFrequency: v }).FCVC)).to.deep.equal([1, 2, 3]);
      expect(['no', 'Sometimes', 'Frequently', 'Always'].map((v) => codes({ snacking: v }).CAEC)).to.deep.equal([0, 1, 2, 3]);
      expect(['no', 'Sometimes', 'Frequently', 'Always'].map((v) => codes({ alcohol: v }).CALC)).to.deep.equal([0, 1, 2, 2]);
      expect(codes({ gender: 'male' }).Gender).to.equal(1);
      expect(codes({ gender: 'female' }).Gender).to.equal(2);
    });

    it('builds a plan survey accepted by /api/medical-report/plan', () => {
      const survey = toPlanSurvey({ ...healthyAnswers(), targetWeightKg: 58 });
      expect(survey).to.deep.equal({
        Gender: 'Female', Age: 30, Height: 1.65, Weight: 60, days_per_week: 4, workout_place: 'home', target_weight: 58,
      });
    });
  });

  describe('validator', () => {
    it('accepts a complete submission and coerces form values', () => {
      const { value, errors } = validateSubmission({
        consent: true,
        answers: { ...healthyAnswers(), age: '30', smoker: 'no', unknownField: 'x' },
      });
      expect(errors).to.equal(undefined);
      expect(value.answers.age).to.equal(30);
      expect(value.answers.smoker).to.equal(false);
      expect(value.answers).to.not.have.property('unknownField');
      expect(value.save).to.equal(true);
      expect(value.externalAiSummary).to.equal(true);
      const optedOut = validateSubmission({ consent: true, answers: healthyAnswers(), externalAiSummary: false });
      expect(optedOut.value.externalAiSummary).to.equal(false);
    });

    it('requires consent', () => {
      const { errors } = validateSubmission({ answers: healthyAnswers() });
      expect(errors.map((e) => e.field)).to.include('consent');
    });

    it('reports every invalid field at once', () => {
      const { errors } = validateSubmission({
        consent: true,
        answers: { ...healthyAnswers(), age: 7, snacking: 'hourly', heightCm: undefined },
      });
      expect(errors.map((e) => e.field)).to.include.members(['age', 'snacking', 'heightCm']);
    });

    it('rejects an implausible height and weight combination', () => {
      const { errors } = validateSubmission({ consent: true, answers: { ...healthyAnswers(), heightCm: 120, weightKg: 300 } });
      expect(errors[0].field).to.equal('weightKg');
    });

    it('rejects a dangerously low target weight', () => {
      const { errors } = validateSubmission({ consent: true, answers: { ...healthyAnswers(), targetWeightKg: 35 } });
      expect(errors[0].field).to.equal('targetWeightKg');
    });
  });

  describe('scoring engine', () => {
    it('computes BMI, healthy range and waist risk', () => {
      const body = engine.computeBodyMetrics(highRiskAnswers());
      expect(body.bmi).to.equal(35.9);
      expect(body.bmiCategory.key).to.equal('obese_2');
      expect(body.healthyWeightRangeKg).to.deep.equal({ min: 56.7, max: 76.3 });
      expect(body.waist.key).to.equal('high');
    });

    it('uses Mifflin-St Jeor for energy targets', () => {
      const answers = healthyAnswers();
      const targets = engine.computeTargets(answers, engine.computeBodyMetrics(answers));
      // 10*60 + 6.25*165 - 5*30 - 161 = 1320.25
      expect(targets.bmr).to.equal(1320);
      expect(targets.tdee).to.equal(Math.round(1320.25 * 1.725));
      expect(targets.calories).to.equal(2280);
      expect(targets.waterLitres).to.equal(2.1);
    });

    it('applies a deficit for weight loss but never goes below the safety floor', () => {
      const answers = { ...healthyAnswers(), primaryGoal: 'lose_weight', weightKg: 48, heightCm: 150, age: 70, activityFrequency: 0 };
      const targets = engine.computeTargets(answers, engine.computeBodyMetrics(answers));
      expect(targets.calories).to.be.at.least(1200);
    });

    it('scores the AUSDRISK-adapted diabetes risk', () => {
      const answers = highRiskAnswers();
      const risk = engine.computeDiabetesRisk(answers, engine.computeBodyMetrics(answers));
      // 6 age + 3 male + 3 family + 6 glucose + 2 BP + 2 smoking + 1 veg + 2 activity + 7 waist
      expect(risk.score).to.equal(32);
      expect(risk.level.key).to.equal('high');
      expect(risk.waistEstimated).to.equal(false);
    });

    it('estimates waist from BMI when waist is not provided and says so', () => {
      const answers = { ...highRiskAnswers(), waistCm: undefined };
      const risk = engine.computeDiabetesRisk(answers, engine.computeBodyMetrics(answers));
      expect(risk.waistEstimated).to.equal(true);
      expect(risk.factors.some((f) => /used in place of waist/.test(f.label))).to.equal(true);
    });

    it('rates a healthy profile highly with low risk', () => {
      const result = engine.assess(healthyAnswers());
      expect(result.overall.score).to.be.at.least(85);
      expect(result.overall.band.key).to.equal('excellent');
      expect(result.overall.risk.key).to.equal('low');
      expect(result.riskFlags).to.have.length(0);
      expect(result.recommendations[0].id).to.equal('maintain');
    });

    it('rates a high-risk profile low, flags risks and prioritises actions', () => {
      const result = engine.assess(highRiskAnswers());
      expect(result.overall.score).to.be.below(40);
      expect(result.overall.risk.key).to.equal('high');
      expect(result.riskFlags[0].severity).to.equal('high');
      const ids = result.recommendations.map((r) => r.id);
      expect(ids).to.include.members(['see_gp', 'quit_smoking', 'weight', 'move_more']);
      expect(result.recommendations[0].priority).to.equal(1);
      result.domains.forEach((d) => expect(d.score).to.be.within(0, 100));
    });

    it('weights domains to exactly 100%', () => {
      const total = Object.values(engine.DOMAIN_WEIGHTS).reduce((a, b) => a + b, 0);
      expect(Math.round(total * 100)).to.equal(100);
    });

    it('is deterministic', () => {
      expect(engine.assess(highRiskAnswers())).to.deep.equal(engine.assess(highRiskAnswers()));
    });
  });

  describe('AI layer', () => {
    it('normalises model predictions and checks agreement with the rules engine', async () => {
      const answers = highRiskAnswers();
      const result = engine.assess(answers);
      const predictionService = {
        predict: async (survey, options) => {
          expect(survey.Gender).to.equal(1);
          expect(options.fetch).to.be.a('function');
          return {
            body: {
              medical_report: {
                obesity_prediction: { obesity_level: 'Obesity_Type_II', confidence: 0.91 },
                diabetes_prediction: { diabetes: 'true', confidence: 87.5 },
              },
            },
          };
        },
      };
      const model = await ai.getModelPredictions(answers, result, { predictionService, fetch: async () => ({}) });
      expect(model.available).to.equal(true);
      expect(model.obesity).to.deep.include({ level: 'Obesity_Type_II', confidence: 91, agreesWithBmi: true, source: 'unlabelled' });
      expect(model.diabetes).to.deep.include({ positive: true, probability: 88, confidence: 88, agreesWithScreening: true });
      expect(model.includesEstimate).to.equal(true); // today's AI service does not label its source
    });

    it('posts exactly the JSON the Python model expects', async () => {
      const { MedicalPredictionService } = require('../../services/medicalPredictionService');
      const service = new MedicalPredictionService();
      let sent;
      const fetch = async (url, init) => {
        sent = { url, body: JSON.parse(init.body) };
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            model_version: '2026.12.1',
            medical_report: {
              obesity_prediction: { obesity_level: 'Normal_Weight', confidence: 0.93, source: 'model' },
              diabetes_prediction: { diabetes: false, confidence: 0.1, source: 'model' },
            },
          }),
        };
      };
      const predictionService = { predict: (survey, options) => service.predict(survey, { ...options, aiBaseUrl: 'http://ai.test/ai-model/medical-report' }) };
      const answers = healthyAnswers();
      const model = await ai.getModelPredictions(answers, engine.assess(answers), { predictionService, fetch });

      expect(sent.url).to.equal('http://ai.test/ai-model/medical-report/retrieve');
      expect(sent.body).to.deep.equal({
        Gender: 2, Age: 30, Height: 1.65, Weight: 60, family_history_with_overweight: 'no',
        FAVC: 0, FCVC: 3, NCP: 3, CAEC: 1, SMOKE: 0, CH2O: 3, SCC: 'yes',
        FAF: 3, TUE: 0, CALC: 1, MTRANS: 'Walking',
      });
      expect(model.available).to.equal(true);
      expect(model.modelVersion).to.equal('2026.12.1');
      expect(model.includesEstimate).to.equal(false);
      // A negative with score 0.10 is 90% confidence in "no signal", not 10%.
      expect(model.diabetes).to.deep.include({ positive: false, probability: 10, confidence: 90, source: 'ai_model' });
    });

    it('labels the AI service\'s rule-based estimate', async () => {
      const answers = healthyAnswers();
      const predictionService = {
        predict: async () => ({
          body: { medical_report: { obesity_prediction: { obesity_level: 'Normal_Weight', confidence: 0.8, source: 'rule_based' } } },
        }),
      };
      const model = await ai.getModelPredictions(answers, engine.assess(answers), { predictionService, fetch: async () => ({}) });
      expect(model.obesity.source).to.equal('ai_service_estimate');
      expect(model.includesEstimate).to.equal(true);
    });

    it('treats an empty report as unavailable, not as a model result', async () => {
      const answers = healthyAnswers();
      for (const medical_report of [{}, [{}], { bmi: 22 }]) {
        const predictionService = { predict: async () => ({ body: { medical_report } }) };
        const model = await ai.getModelPredictions(answers, engine.assess(answers), { predictionService, fetch: async () => ({}) });
        expect(model.available, JSON.stringify(medical_report)).to.equal(false);
        expect(model.source).to.equal('rules_engine');
      }
    });

    it('keeps an unreadable diabetes answer unknown instead of showing it as negative', async () => {
      const answers = highRiskAnswers();
      const predictionService = {
        predict: async () => ({
          body: {
            medical_report: {
              obesity_prediction: { obesity_level: 'Obesity_Type_II', confidence: 0.9, source: 'model' },
              diabetes_prediction: { diabetes: 'maybe', confidence: 0.7, source: 'model' },
            },
          },
        }),
      };
      const model = await ai.getModelPredictions(answers, engine.assess(answers), { predictionService, fetch: async () => ({}) });
      expect(model.available).to.equal(true);
      expect(model.diabetes.positive).to.equal(null);
      expect(model.diabetes.confidence).to.equal(null);
      expect(model.diabetes.agreesWithScreening).to.equal(null);
      expect(model.includesEstimate).to.equal(true);

      // The plan then uses the rules engine's diabetes result, not a guessed negative.
      const { buildPlanRequest } = require('../../services/healthAssessmentService');
      const result = engine.assess(answers);
      const plan = buildPlanRequest(answers, result, model);
      expect(plan.medical_report[0].diabetes_prediction).to.deep.equal({
        diabetes: result.diabetesRisk.level.key === 'high',
        confidence: null,
      });
    });

    it('uses the FE-06 gateway as its only prediction path', async () => {
      const calls = [];
      const gateway = { predict: async (inputs, context) => { calls.push({ inputs, context }); return { prediction: { status: 'unavailable' }, explainability: { warnings: ['circuit_open'] } }; } };
      const answers = healthyAnswers();
      const model = await ai.getModelPredictions(answers, engine.assess(answers), { gateway, userId: 7 });
      expect(calls).to.have.length(1);
      expect(calls[0].inputs).to.deep.equal(toContractInputs(answers));
      expect(calls[0].context).to.deep.equal({ userId: 7 });
      expect(model).to.deep.include({ available: false, warnings: ['circuit_open'] });
    });

    it('keeps a genuine 0 confidence and uses null when it is missing', () => {
      expect(ai.toPercent(0)).to.equal(0);
      expect(ai.toPercent(null)).to.equal(null);
      expect(ai.toPercent(undefined)).to.equal(null);
      expect(ai.toPercent('')).to.equal(null);
      expect(ai.toPercent(0.42)).to.equal(42);
    });

    it('sends nothing to an external LLM when the user declines the AI summary', async () => {
      const answers = healthyAnswers();
      let called = false;
      const provider = async () => { called = true; return { text: '{}' }; };
      const narrative = await ai.getNarrative(engine.assess(answers), answers, { narrativeProviders: [provider], allowExternalAi: false });
      expect(called).to.equal(false);
      expect(narrative.source).to.equal('template');
    });

    it('uses Gemini only when a paid-tier key is confirmed', () => {
      expect(ai.defaultProviders({ GEMINI_API_KEY: 'k' })).to.have.length(0);
      expect(ai.defaultProviders({ GEMINI_API_KEY: 'k', HEALTH_ASSESSMENT_GEMINI_PAID_TIER: 'true' })).to.have.length(1);
      expect(ai.defaultProviders({ GROQ_API_KEY: 'k' })).to.have.length(1);
    });

    it('falls back to the rules engine when the model is unreachable', async () => {
      const answers = healthyAnswers();
      const predictionService = { predict: async () => { throw new Error('ECONNREFUSED'); } };
      const model = await ai.getModelPredictions(answers, engine.assess(answers), { predictionService, fetch: async () => ({}) });
      expect(model).to.deep.include({ available: false, source: 'rules_engine', reason: 'AI model unavailable' });
      expect(model.warnings).to.deep.equal(['model_unreachable']);
    });

    it('uses the LLM narrative when a provider answers with JSON', async () => {
      const answers = healthyAnswers();
      const provider = async (message) => {
        expect(message).to.not.include('165'); // no raw height in the prompt
        return { text: '```json\n{"headline":"Great work","summary":"You are doing well.","motivation":"Keep going."}\n```', model: 'stub' };
      };
      const narrative = await ai.getNarrative(engine.assess(answers), answers, { narrativeProviders: [provider] });
      expect(narrative).to.deep.equal({ headline: 'Great work', summary: 'You are doing well.', motivation: 'Keep going.', source: 'llm', model: 'stub' });
    });

    it('falls back to a template narrative when every provider fails', async () => {
      const answers = highRiskAnswers();
      const failing = async () => ({ text: 'not json' });
      const narrative = await ai.getNarrative(engine.assess(answers), answers, { narrativeProviders: [failing] });
      expect(narrative.source).to.equal('template');
      expect(narrative.summary).to.match(/out of 100/);
    });
  });

  describe('service', () => {
    const fakeAi = {
      getModelPredictions: async () => ({ available: false, source: 'rules_engine' }),
      getNarrative: async () => ({ headline: 'h', summary: 's', motivation: 'm', source: 'template' }),
    };

    it('scores, compares with the previous result and persists', async () => {
      const created = [];
      const repository = {
        listForUser: async () => [{ id: 'prev', createdAt: '2026-10-01T00:00:00Z', overallScore: 50 }],
        create: async (userId, assessment) => {
          created.push({ userId, assessment });
          return { id: 'new-id', createdAt: '2026-11-17T00:00:00Z' };
        },
      };
      const service = createHealthAssessmentService({ repository, ai: fakeAi });
      const out = await service.submit(7, { answers: healthyAnswers(), save: true });

      expect(out.id).to.equal('new-id');
      expect(out.persisted).to.equal(true);
      expect(out.comparison.trend).to.equal('improved');
      expect(out.comparison.delta).to.equal(out.result.overall.score - 50);
      expect(out.planRequest.medical_report[0].obesity_prediction.obesity_level).to.equal('Normal_Weight');
      expect(created[0].userId).to.equal(7);
      expect(created[0].assessment.answers.heightCm).to.equal(165);
    });

    it('still returns the result when saving fails', async () => {
      const repository = {
        listForUser: async () => [],
        create: async () => { throw new Error('db down'); },
      };
      const service = createHealthAssessmentService({ repository, ai: fakeAi });
      const out = await service.submit(7, { answers: healthyAnswers(), save: true });
      expect(out.persisted).to.equal(false);
      expect(out.persistError).to.be.a('string');
      expect(out.result.overall.score).to.be.a('number');
    });

    it('builds the plan request with real confidence: 0 kept, missing as null', () => {
      const { buildPlanRequest } = require('../../services/healthAssessmentService');
      const answers = healthyAnswers();
      const result = engine.assess(answers);

      const zero = buildPlanRequest(answers, result, {
        available: true,
        obesity: { level: 'Normal_Weight', confidence: 0 },
        diabetes: { positive: false, confidence: 0 },
      });
      expect(zero.medical_report[0].obesity_prediction.confidence).to.equal(0);
      expect(zero.medical_report[0].diabetes_prediction.confidence).to.equal(0);

      const missing = buildPlanRequest(answers, result, {
        available: true,
        obesity: { level: 'Normal_Weight', confidence: null },
        diabetes: { positive: false },
      });
      expect(missing.medical_report[0].obesity_prediction.confidence).to.equal(null);
      expect(missing.medical_report[0].diabetes_prediction.confidence).to.equal(null);

      const rulesOnly = buildPlanRequest(answers, result, { available: false });
      expect(rulesOnly.medical_report[0].obesity_prediction).to.deep.equal({ obesity_level: 'Normal_Weight', confidence: null });
      expect(rulesOnly.medical_report[0].diabetes_prediction).to.deep.equal({ diabetes: false, confidence: null });
    });

    it('passes the user\'s external AI summary choice to the narrative', async () => {
      const seen = [];
      const ai = { ...fakeAi, getNarrative: async (r, a, opts) => { seen.push(opts); return fakeAi.getNarrative(); } };
      const repository = { listForUser: async () => [], create: async () => ({ id: 'x', createdAt: 'now' }) };
      const service = createHealthAssessmentService({ repository, ai });
      await service.submit(7, { answers: healthyAnswers(), save: false, externalAiSummary: false });
      await service.submit(7, { answers: healthyAnswers(), save: false });
      expect(seen).to.deep.equal([{ allowExternalAi: false }, { allowExternalAi: true }]);
    });

    it('does not persist when the user opts out', async () => {
      let called = false;
      const repository = { listForUser: async () => [], create: async () => { called = true; } };
      const service = createHealthAssessmentService({ repository, ai: fakeAi });
      const out = await service.submit(7, { answers: healthyAnswers(), save: false });
      expect(called).to.equal(false);
      expect(out.persisted).to.equal(false);
      expect(out.persistError).to.equal(null);
    });

    it('builds history stats and an oldest-first trend', async () => {
      const repository = {
        listForUser: async (_u, { limit }) => {
          expect(limit).to.equal(50);
          return [
            { id: 'c', createdAt: '2026-11-01', overallScore: 72 },
            { id: 'b', createdAt: '2026-10-01', overallScore: 64 },
            { id: 'a', createdAt: '2026-09-01', overallScore: 58 },
          ];
        },
      };
      const service = createHealthAssessmentService({ repository, ai: fakeAi });
      const out = await service.history(7, { limit: 500 });
      expect(out.trend.map((t) => t.id)).to.deep.equal(['a', 'b', 'c']);
      expect(out.stats).to.deep.equal({ count: 3, latestScore: 72, bestScore: 72, changeSinceFirst: 14 });
    });

    it('raises 404 for assessments the user does not own', async () => {
      const repository = { findForUser: async () => null, deleteForUser: async () => false };
      const service = createHealthAssessmentService({ repository, ai: fakeAi });
      for (const call of [() => service.getById(7, 'x'), () => service.remove(7, 'x')]) {
        try {
          await call();
          expect.fail('should have thrown');
        } catch (error) {
          expect(error.statusCode).to.equal(404);
        }
      }
    });

    it('classifies small score changes as steady', () => {
      expect(buildComparison({ id: 'p', overallScore: 70 }, { overall: { score: 71 } }).trend).to.equal('steady');
      expect(buildComparison(null, { overall: { score: 71 } })).to.equal(null);
    });
  });
});
