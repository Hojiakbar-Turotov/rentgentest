export const POINTS_PER_CORRECT = 5;
export const QUESTIONS_PER_MODULE = 24;
export const MAX_MODULE_POINTS = POINTS_PER_CORRECT * QUESTIONS_PER_MODULE;
export const MAX_TOTAL_POINTS = 18 * MAX_MODULE_POINTS;

export function gradeForPercentage(pct) {
  if (pct >= 86) {
    return { value: 5, label: "A'lo", tone: "success" };
  }
  if (pct >= 71) {
    return { value: 4, label: "Yaxshi", tone: "info" };
  }
  if (pct >= 56) {
    return { value: 3, label: "Qoniqarli", tone: "warning" };
  }
  return { value: 2, label: "Qoniqarsiz", tone: "danger" };
}

/**
 * Evaluate a list of quiz items against user's selections.
 * Each item in quizItems has:
 *   { questionId, questionObj, optionOrder }
 * answersMap maps questionId -> selectedOriginalIndex (number | null)
 */
export function evaluateAttempt(quizItems, answersMap) {
  let correctCount = 0;
  let wrongCount = 0;
  let unansweredCount = 0;
  let points = 0;

  const items = quizItems.map((entry) => {
    const q = entry.questionObj;
    const rawSel = answersMap.get(q.id);
    const selectedOriginalIndex =
      typeof rawSel === "number" && Number.isInteger(rawSel) ? rawSel : null;
    const isAnswered = selectedOriginalIndex !== null;
    const isCorrect = isAnswered && selectedOriginalIndex === q.correctIndex;
    const earnedPoints = isCorrect ? q.points || POINTS_PER_CORRECT : 0;

    if (!isAnswered) {
      unansweredCount += 1;
    } else if (isCorrect) {
      correctCount += 1;
      points += earnedPoints;
    } else {
      wrongCount += 1;
    }

    return {
      questionId: q.id,
      moduleId: q.moduleId,
      moduleOrder: q.moduleOrder,
      optionOrder: entry.optionOrder,
      selectedOriginalIndex,
      correctOriginalIndex: q.correctIndex,
      isAnswered,
      isCorrect,
      earnedPoints,
    };
  });

  const totalQuestions = quizItems.length;
  const maxPoints = totalQuestions * POINTS_PER_CORRECT;
  const percentage = maxPoints > 0 ? Math.round((points / maxPoints) * 100) : 0;
  const grade = gradeForPercentage(percentage);

  return {
    totalQuestions,
    correctCount,
    wrongCount,
    unansweredCount,
    points,
    maxPoints,
    percentage,
    grade,
    items,
  };
}

export function computeModuleStats(moduleId, attempts) {
  const modAttempts = attempts.filter((a) => a.moduleId === moduleId && !a.isMistakeSession);
  if (modAttempts.length === 0) {
    return {
      attemptCount: 0,
      bestAttempt: null,
      lastAttempt: null,
      avgPercentage: 0,
      bestPoints: 0,
      bestPercentage: 0,
    };
  }

  let bestAttempt = modAttempts[0];
  let sumPct = 0;
  for (const a of modAttempts) {
    sumPct += a.percentage;
    if (
      a.points > bestAttempt.points ||
      (a.points === bestAttempt.points && a.finishedAt > bestAttempt.finishedAt)
    ) {
      bestAttempt = a;
    }
  }

  // attempts are sorted newest first
  const lastAttempt = modAttempts[0];
  return {
    attemptCount: modAttempts.length,
    bestAttempt,
    lastAttempt,
    avgPercentage: Math.round(sumPct / modAttempts.length),
    bestPoints: bestAttempt.points,
    bestPercentage: bestAttempt.percentage,
  };
}

export function computeOverallStats(modules, attempts) {
  let totalBestPoints = 0;
  let completedModules = 0;
  let excellentModules = 0;

  for (const mod of modules) {
    const stats = computeModuleStats(mod.id, attempts);
    if (stats.attemptCount > 0) {
      completedModules += 1;
      totalBestPoints += stats.bestPoints;
      if (stats.bestPercentage >= 86) {
        excellentModules += 1;
      }
    }
  }

  const totalAttempts = attempts.length;
  const avgPercentage =
    totalAttempts > 0
      ? Math.round(attempts.reduce((acc, a) => acc + a.percentage, 0) / totalAttempts)
      : 0;
  const overallProgressPct = Math.round((totalBestPoints / MAX_TOTAL_POINTS) * 100);

  return {
    totalBestPoints,
    maxTotalPoints: MAX_TOTAL_POINTS,
    overallProgressPct,
    completedModules,
    excellentModules,
    totalModules: modules.length,
    totalAttempts,
    avgPercentage,
  };
}

/**
 * Returns question IDs whose most recent recorded answer was incorrect.
 * Once a user later answers a question correctly (in a module attempt or mistake session),
 * it is cleared from the active mistake bank.
 */
export function computeMistakeQuestionIds(attempts) {
  // attempts are newest-first; take first (latest) seen outcome per questionId
  const latestOutcome = new Map();
  for (const attempt of attempts) {
    if (!Array.isArray(attempt.items)) continue;
    for (const item of attempt.items) {
      if (!latestOutcome.has(item.questionId)) {
        latestOutcome.set(item.questionId, item);
      }
    }
  }

  const mistakeIds = [];
  for (const [qId, item] of latestOutcome.entries()) {
    if (item.isAnswered && !item.isCorrect) {
      mistakeIds.push(qId);
    }
  }
  mistakeIds.sort((a, b) => a - b);
  return mistakeIds;
}
