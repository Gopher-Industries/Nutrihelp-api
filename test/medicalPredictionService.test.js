const { expect } = require('chai');

const { ServiceError } = require('../services/serviceError');
const {
  MedicalPredictionService,
  encodeMedicalSurvey,
  normalizeReportPayload
} = require('../services/medicalPredictionService');

describe('Medical prediction service', () => {
  it('encodes mixed survey inputs into the AI payload format', () => {
    const encoded = encodeMedicalSurvey({
      Gender: 'male',
      Age: '42',
      Height: '1.75',
      Weight: '82',
      family_history_with_overweight: 'Yes',
      FAVC: 'true',
      FCVC: '3',
      NCP: '4',
      CAEC: '2',
      SMOKE: 'no',
      CH2O: '2.5',
      SCC: false,
      FAF: '1',
      TUE: '4',
      CALC: '1',
      MTRANS: 'bus'
    });

    expect(encoded).to.deep.equal({
      Gender: 1,
      Age: 42,
      Height: 1.75,
      Weight: 82,
      family_history_with_overweight: 'yes',
      FAVC: 1,
      FCVC: 3,
      NCP: 4,
      CAEC: 2,
      SMOKE: 0,
      CH2O: 2.5,
      SCC: 'no',
      FAF: 1,
      TUE: 4,
      CALC: 1,
      MTRANS: 'Public_Transportation'
    });
  });

  it('returns normalized medical reports from AI responses', async () => {
    const service = new MedicalPredictionService();
    const fetchStub = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        medical_report: {
          bmi: 27.5,
          obesity_prediction: { obesity_level: 'Overweight' }
        }
      })
    });

    const result = await service.predict({ Gender: 'female' }, { fetch: fetchStub });

    expect(result).to.deep.equal({
      statusCode: 200,
      body: {
        survey_id: null,
        medical_report: {
          bmi: 27.5,
          obesity_prediction: { obesity_level: 'Overweight' }
        }
      }
    });
  });

  it('surfaces AI error payloads as service errors', async () => {
    const service = new MedicalPredictionService();
    const fetchStub = async () => ({
      ok: false,
      status: 422,
      text: async () => JSON.stringify({ detail: 'Bad payload' })
    });

    try {
      await service.predict({}, { fetch: fetchStub });
      throw new Error('Expected predict to throw');
    } catch (error) {
      expect(error).to.be.instanceOf(ServiceError);
      expect(error.statusCode).to.equal(422);
      expect(error.message).to.equal('AI retrieve error');
      expect(error.details).to.deep.equal({ detail: 'Bad payload' });
    }
  });

  describe('explicit field encoding for the Python model', () => {
    const friendly = {
      Gender: 'female',
      Age: 35,
      Height: 1.65,
      Weight: 70,
      family_history_with_overweight: true,
      FAVC: false,
      FCVC: 2,
      NCP: 3,
      CAEC: 'Sometimes',
      SMOKE: 'no',
      CH2O: 2,
      SCC: true,
      FAF: 1,
      TUE: 1,
      CALC: 'never',
      MTRANS: 'Walking'
    };

    it('sends Gender as 1 for male and 2 for female (never 0)', () => {
      expect(encodeMedicalSurvey({ Gender: 'male' }).Gender).to.equal(1);
      expect(encodeMedicalSurvey({ Gender: 'Female' }).Gender).to.equal(2);
      expect(encodeMedicalSurvey({ Gender: 2 }).Gender).to.equal(2);
    });

    it('keeps family_history_with_overweight and SCC as "yes"/"no" strings', () => {
      const encoded = encodeMedicalSurvey({ family_history_with_overweight: 1, SCC: false });
      expect(encoded.family_history_with_overweight).to.equal('yes');
      expect(encoded.SCC).to.equal('no');
    });

    it('encodes CAEC as 0-3 and CALC as 0-2, collapsing alcohol "always" to 2', () => {
      expect(['no', 'Sometimes', 'Frequently', 'Always'].map((v) => encodeMedicalSurvey({ CAEC: v }).CAEC))
        .to.deep.equal([0, 1, 2, 3]);
      expect(['never', 'Sometimes', 'Frequently', 'Always'].map((v) => encodeMedicalSurvey({ CALC: v }).CALC))
        .to.deep.equal([0, 1, 2, 2]);
    });

    it('rejects values it cannot map instead of guessing', () => {
      expect(() => encodeMedicalSurvey({ Gender: 'unknown', CAEC: 'often' }))
        .to.throw(ServiceError)
        .with.property('statusCode', 400);
    });

    it('drops fields the model does not use', () => {
      expect(encodeMedicalSurvey({ Gender: 'male', userId: 7, email: 'a@b.c' })).to.deep.equal({ Gender: 1 });
    });

    it('posts exactly the expected JSON to {AI_BASE_URL}/retrieve', async () => {
      let sent;
      const fetchStub = async (url, init) => {
        sent = { url, body: JSON.parse(init.body) };
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ medical_report: { obesity_prediction: { obesity_level: 'Normal_Weight' } } })
        };
      };
      await new MedicalPredictionService().predict(friendly, {
        fetch: fetchStub,
        aiBaseUrl: 'http://ai.test/ai-model/medical-report/'
      });

      expect(sent.url).to.equal('http://ai.test/ai-model/medical-report/retrieve');
      expect(sent.body).to.deep.equal({
        Gender: 2,
        Age: 35,
        Height: 1.65,
        Weight: 70,
        family_history_with_overweight: 'yes',
        FAVC: 0,
        FCVC: 2,
        NCP: 3,
        CAEC: 1,
        SMOKE: 0,
        CH2O: 2,
        SCC: 'yes',
        FAF: 1,
        TUE: 1,
        CALC: 0,
        MTRANS: 'Walking'
      });
    });
  });

  describe('report normalisation', () => {
    it('treats an empty medical_report as no report', () => {
      expect(normalizeReportPayload({ medical_report: {} })).to.equal(null);
      expect(normalizeReportPayload({ medical_report: [{}] })).to.equal(null);
      expect(normalizeReportPayload({ medical_report: { bmi: 22 } })).to.equal(null);
    });

    it('throws for an empty report when the caller supplied fetch', async () => {
      const fetchStub = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ medical_report: {} }) });
      try {
        await new MedicalPredictionService().predict({ Gender: 'male' }, { fetch: fetchStub });
        throw new Error('Expected predict to throw');
      } catch (error) {
        expect(error).to.be.instanceOf(ServiceError);
        expect(error.statusCode).to.equal(400);
      }
    });

    it('preserves model_version and model_name from the AI response', () => {
      const normalized = normalizeReportPayload({
        model_version: '2.1.0',
        model_name: 'nutrihelp-medical-report',
        medical_report: { diabetes_prediction: { diabetes: false, confidence: 0.1, source: 'model' } }
      });
      expect(normalized.model_version).to.equal('2.1.0');
      expect(normalized.model_name).to.equal('nutrihelp-medical-report');
      expect(normalized.medical_report.diabetes_prediction.source).to.equal('model');
    });
  });
});
