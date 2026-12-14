export const DIFFICULTIES = {
  rookie: { label: 'Rookie', maxAttackWait: 5, reaction: 0.12, combo: 0.20, followUp: 1.20, block: 0.25, catchDive: 0.12, avoidDive: 0.32 },
  pro:    { label: 'Pro', maxAttackWait: 3,    reaction: 0.06, combo: 0.50, followUp: 0.80, block: 0.40, catchDive: 0.30, avoidDive: 0.65 },
  legend: { label: 'Legend', maxAttackWait: 2, reaction: 0.04, combo: 0.75, followUp: 0.45, block: 0.65, catchDive: 0.45, avoidDive: 0.85 }
};

export function normalizeDifficulty(value) {
  return typeof value === 'string' && Object.hasOwn(DIFFICULTIES, value) ? value : 'pro';
}
