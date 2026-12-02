# FE-04: AI Health Assessment

A complete health assessment feature: a guided questionnaire, an explainable scoring engine, NutriHelp AI model cross-check, an LLM-written summary, encrypted history and a 4-week plan, all behind one screen.

## What the user gets

1. **Intro and consent.** Explains the check-in, asks for the "not a diagnosis" consent and whether to save the result. Offers "Start from my last answers" and a link to the last result.
2. **Five-step wizard** (About you, Eating habits, Lifestyle, Activity & history, Your goals) then a **Review** step. Inline validation, progress bar, keyboard and screen-reader friendly. Unsaved answers survive a page refresh (session storage).
3. **Results**
   - Overall wellness score (0 to 100) on a segmented dial. Each segment is one of six domains, sized by its weight and filled by its score.
   - Six domain scores: body composition, nutrition, activity, metabolic health, lifestyle, hydration.
   - BMI on a scale, healthy weight range, waist risk, waist-to-height ratio.
   - Daily targets: energy, protein, water, fibre, activity.
   - Risk flags ordered by severity, and an action plan ordered by impact.
   - Type 2 diabetes screening with the points behind it.
   - AI model check: the NutriHelp model's predictions and whether they agree with the rules engine.
   - Trend against the previous assessment, 4-week plan, print/PDF, history.
4. **History**: score trend chart, best and latest score, open or delete past assessments.

## API

Mounted at `/api/health-assessment`. Documented in `index.yaml` (tag `HealthAssessment`).

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| GET | `/questions` | public | Questionnaire definition that drives the UI |
| POST | `/` | user | Submit answers, returns the full assessment (rate limited, 10 per 15 min) |
| GET | `/history?limit=12` | user | Summaries, trend, stats |
| GET | `/latest` | user | Most recent full assessment or `null` |
| GET | `/:id` | user | One assessment (owner only) |
| POST | `/:id/plan` | user | 4-week plan built from the assessment |
| DELETE | `/:id` | user | Delete one assessment (owner only) |

A full example response is in `sample-assessment-response.json`.

## How the backend fits together

```
routes/healthAssessment.js            auth, rate limit, routing
controller/healthAssessmentController.js   envelope, id checks, error mapping
validators/healthAssessmentValidator.js    Joi schema generated from the questionnaire
services/healthAssessmentService.js        orchestration
services/healthAssessment/
  questionnaire.js     single source of truth for questions (UI, validation, AI mapping)
  scoringEngine.js     pure, deterministic scoring
  aiInsights.js        AI model check via the FE-06 gateway + LLM narrative, each with fallback
repositories/healthAssessmentRepository.js encrypted persistence, scoped by user
database/migrations/005_create_health_assessments.sql
```

### Scoring method

| Output | Method |
| --- | --- |
| BMI bands | WHO adult classification |
| Waist risk | WHO / NHMRC: men 94 / 102 cm, women 80 / 88 cm |
| Energy | Mifflin-St Jeor resting energy x activity factor (1.2 to 1.725); 500 kcal deficit for weight loss, floor of 1200 / 1500 kcal |
| Protein | 0.8 g/kg, 1.2 g/kg for 65+ or weight loss, 1.6 g/kg for muscle gain; healthy reference weight used when BMI is 30+ |
| Water | 35 ml/kg, 1.5 to 4 L |
| Diabetes risk | Points adapted from AUSDRISK; BMI is used in place of waist when waist is not given, and the result says so |
| Overall score | Weighted mean: body 20%, nutrition 20%, activity 20%, metabolic 15%, lifestyle 15%, hydration 10% |

### Reliability

- **One prediction path (FE-06).** FE-04 does not call the AI model directly. It sends its answers, converted to FE-06 contract inputs (`toContractInputs`), to the FE-06 prediction gateway in-process (`services/aiAssessment/gateway.js`), the same code behind `POST /api/ai-assessment/predict`. Both screens therefore share one feature encoding, one meaning for confidence and probability, the same source labels, fallback, circuit breaker and metrics. FE-04 only adds its own checks of whether the model agrees with its scoring engine.
- **AI model down?** The assessment still completes from the rules engine and the screen says so. Timeout and circuit breaker are the FE-06 gateway's (`AI_ASSESSMENT_MODEL_TIMEOUT_MS`, 8 s).
- **Unknown model answers stay unknown.** If the model's diabetes answer can't be read, it is shown as "Unclear", never as a negative, and the 4-week plan uses the scoring engine's diabetes result instead.
- **No LLM key or LLM fails?** A deterministic summary is written instead (Groq first, then Gemini if `HEALTH_ASSESSMENT_GEMINI_PAID_TIER=true`, 12 s timeout each).
- **AI service returns its own estimate?** The NutriHelp-AI service can answer 200 with a rule-based estimate when one of its models fails. Each prediction carries a `source` (`ai_model`, `ai_service_estimate` or `unlabelled`) and the screen labels anything that is not model output. An empty `medical_report` is treated as "model unavailable", never as a result.
- **Confidence.** Model scores are 0-1. For diabetes the score is the probability of the positive class, so the confidence shown is for the result displayed (a negative with score 0.10 shows 90%). A genuine 0 is kept; a missing confidence is `null`, including in the 4-week plan request. No confidence is invented.
- **Database down?** The user still gets the result (HTTP 200, `persisted: false`, with a message) instead of losing it.

### Security and privacy

- All endpoints except `/questions` use `authenticateToken`. The user id always comes from the token, never the request body. `npm run check:route-guards` passes.
- Every read and delete is scoped by `user_id`, so ids cannot be guessed to reach another user's data (IDOR).
- Answers and results are stored as AES-256-GCM ciphertext via `encryptionService` (CS-17). Plain columns hold only score, band and risk level. RLS is enabled on the table.
- No question accepts free text, so nothing the user types can reach the LLM prompt (no prompt injection surface).
- **What is sent to the external LLM (Groq / Gemini).** No identifiers (no name, email, user id or exact age, height or weight) and no free text. It is still health information: age band (e.g. "30s"), primary goal, BMI and BMI category, diabetes screening level, the six domain scores, the overall score and band, the titles of the top three risks and top three actions, and the daily calorie and water targets (`buildNarrativeFacts` in `aiInsights.js`).
- **Consent.** The intro screen has a separate, pre-ticked choice explaining that an anonymised summary is sent to an external AI provider to write the text, even when the result is not saved. Unticking it (`externalAiSummary: false`) means nothing is sent to any LLM and a template summary is used. Whether this should be opt-in instead is an open question for Cyber Security.
- **Provider terms.** Gemini's unpaid tier allows Google to use submitted content (and human reviewers to read it) to improve its products; the paid tier does not. Gemini is therefore only used when `HEALTH_ASSESSMENT_GEMINI_PAID_TIER=true` confirms a paid key. Groq's data processing terms prohibit training on customer data and it does not retain inference data by default (Zero Data Retention can be enabled in its console). Re-check both against current terms before go-live.
- **NutriHelp-AI model call.** Raw age, height, weight, smoking and alcohol answers are sent to `AI_BASE_URL`. Today that call is plain HTTP with no service token (same as `/api/medical-report`). Cyber recommends HTTPS plus a service token before production if the AI service runs on another host; tracked as a separate ticket for the shared fetch path.
- Internal errors are never returned to the client.

## Setup

1. Run `database/migrations/005_create_health_assessments.sql` in the Supabase SQL editor. It requires `public.users.user_id` and fails with an error if it is missing, so the `ON DELETE CASCADE` foreign key is always created.
2. Make sure `ENCRYPTION_KEY` is set (already required by CS-17).
3. Optional: `GROQ_API_KEY`, or `GEMINI_API_KEY` with `HEALTH_ASSESSMENT_GEMINI_PAID_TIER=true` (paid key only), for the AI summary, and `AI_BASE_URL` for the NutriHelp AI model. `AI_BASE_URL` must include the `/ai-model/medical-report` prefix; the backend posts to `{AI_BASE_URL}/retrieve`. Optional tuning: `HEALTH_ASSESSMENT_SUBMIT_LIMIT`, `HEALTH_ASSESSMENT_NARRATIVE_TIMEOUT_MS`, and the FE-06 `AI_ASSESSMENT_*` settings for the model call.

## Frontend integration

Files: `src/api/healthAssessment.js` and `src/pages/HealthAssessment/`. No new dependencies; it uses React and the shared axios client (`src/api/client.js`).

These files are kept here as the reference implementation for review. They are not served by the API; the screen goes live once it is added to the NutriHelp web repo (separate PR there). Copy both into the NutriHelp web app and add a route:

```jsx
import HealthAssessment from './pages/HealthAssessment';

<Route path="/health-assessment" element={<HealthAssessment />} />
```

The service sends `Authorization: Bearer <token>` from local or session storage (`accessToken`, `access_token`, `token` or `jwt`). If your app already sets this header in an axios interceptor, nothing else is needed.

## Tests

```
npx mocha test/unit/healthAssessment.test.js test/unit/healthAssessmentRoutes.test.js --exit
```

Tests covering the questionnaire, validator, every formula, risk and recommendation rules, AI fallback paths, persistence failure, history, ownership (404), auth on every endpoint, and plan generation. They run without a database, AI server or API key, and sit in `test/unit` so they run in the blocking CI job.
