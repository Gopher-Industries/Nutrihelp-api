const test = require('node:test');
const assert = require('node:assert/strict');
const { withRecipeServing } = require('../services/recipeServing');

const row = Object.freeze({ total_servings: '4', carbohydrates: '160', sugar: 32 });
const expected = { carbohydrates: 40, sugar: 8 };

test('divide totals once without changing the original values', () => {
  const result = withRecipeServing(row);
  assert.deepEqual(result.nutrition_per_serving, expected);
  assert.equal(result.carbohydrates, '160');
  assert.deepEqual(withRecipeServing(result), result);
  assert.equal(withRecipeServing({ ...row, carbohydrates: 120.01 }).nutrition_per_serving.carbohydrates, 30.0025);
});

test('invalid counts do not assume a single serving', () => {
  for (const total_servings of [undefined, null, '', ' ', '0', 0, -1, true, '4g', Infinity]) {
    assert.equal(withRecipeServing({ ...row, total_servings }).nutrition_per_serving, null);
  }
});

test('unknown values stay unknown and zero stays zero', () => {
  for (const carbohydrates of [undefined, null, '', false, -2, Infinity]) {
    assert.deepEqual(withRecipeServing({ ...row, carbohydrates, sugar: 0 }).nutrition_per_serving,
      { carbohydrates: null, sugar: 0 });
  }
});

test('nutrition lookup requests serving count and returns grams per serving', async () => {
  const db = require.resolve('../dbConnection.js');
  const controller = require.resolve('../controller/recipeNutritionController');
  const query = {
    from() { return this; },
    select(columns) { this.columns = columns; return this; },
    ilike() { return this; },
    limit() { return { data: [row] }; },
  };
  const original = require.cache[db];
  require.cache[db] = { loaded: true, exports: query };
  try {
    const { getRecipeNutritionByName } = require(controller);
    const res = { status(code) { this.code = code; return this; }, json(body) { return body; } };
    const payload = await getRecipeNutritionByName({ query: { name: 'example' } }, res);
    assert.equal(res.code, 200);
    for (const field of Object.keys(row)) assert.ok(query.columns.includes(field));
    assert.ok(query.columns.includes('serving_coverage:ingredients->nutrition_coverage'));
    assert.deepEqual(payload.data.nutrition_per_serving, expected);
    assert.equal(payload.data.sugar, 32);
    query.limit = () => ({ data: [{ ...row, serving_coverage: {
      ingredients: 2, weighed: 2, counted: { carbohydrates: 1, sugar: 2 },
    } }] });
    const partial = await getRecipeNutritionByName({ query: { name: 'partial' } }, res);
    assert.deepEqual(partial.data.nutrition_per_serving, { carbohydrates: null, sugar: 8 });
    assert.equal('serving_coverage' in partial.data, false);
  } finally {
    delete require.cache[controller];
    if (original) require.cache[db] = original;
    else delete require.cache[db];
  }
});

test('library copies use servings, AI per-serving figures are never divided twice', () => {
  const { withLibraryServing } = require('../services/recipeServing');
  const legacy = { source: 'legacy_migration', servings: 4, carbohydrates: 160, sugar: 32 };
  const ai = { source: 'admin_ai', ai_generated: true, servings: 4, ...expected };
  assert.deepEqual(withLibraryServing(legacy).nutrition_per_serving, expected);
  assert.deepEqual(withLibraryServing(ai).nutrition_per_serving, expected);
  assert.equal(withLibraryServing({ ...ai, ai_generated: false }).nutrition_per_serving, null);
  assert.equal(withLibraryServing({ ...legacy, source: 'user_created' }).nutrition_per_serving, null);
  assert.equal(withLibraryServing({ ...legacy, servings: 0 }).nutrition_per_serving, null);
});

test('user recipes with a small missing ingredient keep totals but hide incomplete per-serving values', () => {
  const { computeRecipeTotals } = require('../services/nutritionSources/recipeTotals');
  for (const missing of ['carbohydrates', 'sugar']) {
    const { totals, coverage } = computeRecipeTotals({
      rows: [
        { id: 1, carbohydrates: 40, sugar: 8 },
        { id: 2, carbohydrates: 40, sugar: 8, [missing]: null },
      ],
      ingredientIds: [1, 2], quantities: [396, 4],
    });
    assert.ok(totals[missing] > 0);
    const recipe = { ...totals, total_servings: 4, ingredients: { nutrition_coverage: coverage } };
    const result = withRecipeServing(recipe);
    assert.equal(result[missing], totals[missing]);
    assert.deepEqual(result.nutrition_per_serving, { ...expected, [missing]: null });
  }
});

test('retain exact boundaries and values just above them for mobile classification', () => {
  for (const carbs of [30, 30.001, 60, 60.001]) {
    const recipe = withRecipeServing({ total_servings: 4, carbohydrates: carbs * 4 });
    assert.deepEqual(recipe.nutrition_per_serving, { carbohydrates: carbs, sugar: null });
  }
});
