// Keep whole-recipe columns unchanged for existing consumers.
function nonNegative(value) {
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    value = Number(value);
  }
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function nutritionPerServing(recipe, count, alreadyPerServing = false) {
  const servings = nonNegative(count);
  if (!servings) return null;

  function grams(value) {
    const total = nonNegative(value);
    if (total === null || alreadyPerServing) return total;
    const amount = total / servings;
    return Number.isFinite(amount) ? amount : null;
  }

  return {
    carbohydrates: grams(recipe.carbohydrates),
    sugar: grams(recipe.sugar), // Total sugar, never a proxy for added sugar.
  };
}

function withRecipeServing(recipe) {
  return { ...recipe, nutrition_per_serving: nutritionPerServing(recipe, recipe.total_servings) };
}

// Legacy copies retain recipe totals. The AI enrichment prompt requests per-serving values.
function withLibraryServing(recipe) {
  let nutrition = null;
  if (recipe.source === 'legacy_migration') {
    nutrition = nutritionPerServing(recipe, recipe.servings);
  } else if (recipe.source === 'admin_ai' && recipe.ai_generated === true) {
    nutrition = nutritionPerServing(recipe, recipe.servings, true);
  }
  return { ...recipe, nutrition_per_serving: nutrition };
}

module.exports = { withRecipeServing, withLibraryServing };
