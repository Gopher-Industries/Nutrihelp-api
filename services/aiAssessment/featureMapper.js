'use strict';

/**
 * Maps contract inputs (plain units) to the features the deployed NutriHelp
 * medical-report model expects (FE-06).
 *
 * This is the ONLY place that knows the model's feature names and encodings.
 * When the AI team changes the model (for example Rashid's Type 2 Diabetes
 * model), this file and the normaliser change; the screen and the contract do
 * not.
 *
 * Every field is mapped explicitly to the codes the NutriHelp-AI model
 * expects (confirmed by the AI team; see the contract doc, Q3):
 *   Gender 1 male / 2 female, CAEC 0-3, CALC 0-2 (the model has no "always"
 *   for alcohol, so it is sent as 2), family_history_with_overweight and SCC
 *   as "yes"/"no", FAVC and SMOKE as 1/0.
 * MedicalPredictionService.encodeMedicalSurvey re-checks the same rules, so
 * this payload goes to Python unchanged.
 */

const SEX_TO_GENDER = { male: 1, female: 2 };

// Snacking between meals: 0 never, 1 sometimes, 2 frequently, 3 always.
const FREQUENCY_TO_CAEC = { never: 0, sometimes: 1, frequently: 2, always: 3 };

// Alcohol: 0 never, 1 sometimes, 2 frequently. No model code for "always".
const FREQUENCY_TO_CALC = { never: 0, sometimes: 1, frequently: 2, always: 2 };

const VEGETABLES_TO_FCVC = { rarely: 1, sometimes: 2, always: 3 };

const TRANSPORT_TO_MTRANS = {
  car: 'Automobile',
  public_transport: 'Public_Transportation',
  motorbike: 'Motorbike',
  bicycle: 'Bike',
  walking: 'Walking',
};

const yesNo = (value) => (value ? 'yes' : 'no');
const oneZero = (value) => (value ? 1 : 0);

/** Daily water in litres to the model's 1 to 3 band. */
function waterBand(litres) {
  if (litres < 1) return 1;
  if (litres <= 2) return 2;
  return 3;
}

/** Active days a week to the model's 0 to 3 activity band (FAF). */
function activityBand(days) {
  if (days <= 0) return 0;
  if (days <= 2) return 1;
  if (days <= 4) return 2;
  return 3;
}

/** Recreational screen hours a day to the model's 0 to 2 band (TUE). */
function screenBand(hours) {
  if (hours <= 2) return 0;
  if (hours <= 5) return 1;
  return 2;
}

/**
 * @param {object} inputs  validated contract inputs
 * @returns {object}       feature payload for the medical-report model
 */
function toModelFeatures(inputs) {
  return {
    Gender: SEX_TO_GENDER[inputs.sex],
    Age: inputs.ageYears,
    Height: Number((inputs.heightCm / 100).toFixed(3)),
    Weight: inputs.weightKg,
    family_history_with_overweight: yesNo(inputs.familyHistoryOverweight),
    // Open with the AI team: the questionnaire asks yes/no, the obesity model
    // reads FAVC as calorie intake. Sent as 1/0 until that is agreed.
    FAVC: oneZero(inputs.highCalorieFoods),
    FCVC: VEGETABLES_TO_FCVC[inputs.vegetableFrequency],
    NCP: inputs.mainMealsPerDay,
    CAEC: FREQUENCY_TO_CAEC[inputs.snackingFrequency],
    SMOKE: oneZero(inputs.smoker),
    CH2O: waterBand(inputs.waterLitresPerDay),
    SCC: yesNo(inputs.monitorsCalories),
    FAF: activityBand(inputs.activityDaysPerWeek),
    TUE: screenBand(inputs.screenTimeHoursPerDay),
    CALC: FREQUENCY_TO_CALC[inputs.alcoholFrequency],
    MTRANS: TRANSPORT_TO_MTRANS[inputs.transport],
  };
}

module.exports = { toModelFeatures, waterBand, activityBand, screenBand };
