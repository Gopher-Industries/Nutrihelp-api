const wellnessRepository = require('../repositories/userWellnessRepository');

async function getAppointmentsPage({ userId, search, from, to }) {
  return wellnessRepository.getAppointmentsPage({ userId, search, from, to });
}

async function getWaterIntakeByUserAndDate(userId, date) {
  return wellnessRepository.getWaterIntakeByUserAndDate(userId, date);
}

async function saveWaterAmount(userId, amountMl, date) {
  const existingId = await wellnessRepository.findWaterIntakeId(userId, date);

  if (existingId) {
    const data = await wellnessRepository.updateWaterAmount(existingId, amountMl, date);
    return { data, created: false };
  }

  const data = await wellnessRepository.insertWaterAmount(userId, amountMl, date);
  return { data, created: true };
}

async function updateWaterGlasses(userId, glassesConsumed, date, updatedAt) {
  return wellnessRepository.upsertWaterGlasses(userId, glassesConsumed, date, updatedAt);
}

module.exports = {
  getAppointmentsPage,
  getWaterIntakeByUserAndDate,
  saveWaterAmount,
  updateWaterGlasses,
};
