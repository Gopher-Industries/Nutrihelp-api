# FE-12 recipe nutrition contract

Use [NutritionPerServing in the OpenAPI specification](../index.yaml) for the machine-readable shape. The API supplies grams per serving. Mobile applies the project's main-meal tagging rules. These tags do not predict diabetes or assess clinical suitability.

## Response locations

| Method and path | Location in the JSON response |
| --- | --- |
| POST /api/recipe/createRecipe (201) | `nutrition_per_serving` |
| POST /api/recipe and GET /api/recipe/community | `recipes[].nutrition_per_serving` |
| GET /api/filter | `[].nutrition_per_serving` |
| GET /api/recipe/nutritionlog?name=Example | `data.nutrition_per_serving` |
| GET /api/recipe-library/public, /community, /my and /add-meal | `data[].nutrition_per_serving` |
| GET /api/recipe-library/{id} | `data.nutrition_per_serving` |

An example recipe excerpt using synthetic data follows.

```json
{
  "total_servings": 4,
  "carbohydrates": 160,
  "sugar": 32,
  "nutrition_per_serving": { "carbohydrates": 40, "sugar": 8 }
}
```

## How to interpret the fields

- Original fields keep their existing meaning. Read the nested values directly. Never divide them again or fall back to whole-recipe totals.
- User recipes saved through `/api/recipe/createRecipe` use ingredient totals divided by `total_servings`. When ingredient coverage is recorded, every ingredient must be weighed and counted for the specific nutrient. Partial sums can still appear in the original fields. Older rows without coverage use the stored totals, whose completeness cannot be independently verified.
- Library rows marked `legacy_migration` use totals divided by `servings`. For `admin_ai` with `ai_generated: true`, the enrichment prompt specifies per-serving amounts, so these are passed through. This assumes the source follows that convention.
- Other library sources, including direct `user_created` private entries with no established basis, return `nutrition_per_serving: null` on reads. A missing, zero or invalid serving count also produces a null object.
- When the object exists both keys are present. Missing, invalid or incomplete values are individually null. A measured zero is valid. Treat absent fields on older servers as unknown. Do not substitute zero for null.
- `sugar` means total sugar. Show it only when available. Do not infer added sugar or trigger an added-sugar warning. The carbohydrate rule can still apply when sugar is unknown.

## Mobile acceptance cases

Use the unrounded carbohydrate value for main meals. These are synthetic test expectations, pending mobile verification.

| Carbohydrate total (g) | Servings | Expected g per serving | Expected mobile behaviour |
| --- | --- | --- | --- |
| 120 | 4 | 30 | More suitable option |
| 120.004 | 4 | 30.001 | Consider limiting |
| 240 | 4 | 60 | Consider limiting |
| 240.004 | 4 | 60.001 | Higher carbohydrate option |
| Unknown or incomplete | 4 | null | No carbohydrate tag |
| 160 | Unknown or zero | null object | No carbohydrate tag |
| 160 with missing sugar | 4 | 40 | Consider limiting, no sugar value |

For the high band, use the carbohydrate wording only. If the combined Figma label implies added sugar, flag the wording for review. The API provides no added-sugar evidence.

Check the same saved recipe on creation, in the user list and after opening it from search. Compare the raw response with the mobile label and record the build, endpoint and screenshot. Repeat with a library entry already expressed per serving and with unknown nutrition. Keep credentials out of screenshots.

## Local checks

Run `npm run openapi:validate` and `node --test test/recipeServing.test.cjs` from the API repository root.
