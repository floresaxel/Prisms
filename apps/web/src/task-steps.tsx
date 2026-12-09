/**
 * Every task's checklist steps, read ONCE for the whole app and shared, so the
 * many places that draw project completion (each project pentagon, the Dashboard
 * card, the Vision Shape, the Roadmap) count steps without a watch apiece.
 * Outside the provider (unit tests) there are no steps: tasks count 0 or 1.
 */
import { createContext, useContext, type ReactNode } from 'react';

import type { StepsByTask } from '@prisms/core';
import { useTaskStepsByTask } from '@prisms/ui';

const NO_STEPS: StepsByTask = new Map();

const StepsContext = createContext<StepsByTask>(NO_STEPS);

export function TaskStepsProvider({ children }: { children: ReactNode }) {
  const steps = useTaskStepsByTask();
  return <StepsContext.Provider value={steps}>{children}</StepsContext.Provider>;
}

export function useStepsByTask(): StepsByTask {
  return useContext(StepsContext);
}
