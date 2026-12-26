/** Compiled by standalone tsc, not a runtime-only type assertion. */
import type {
  PageAgentExecutionMode,
  PageAgentToolConfigPatch,
  BatchStep,
  BatchExecutionSummary,
  BatchStepReport,
  BatchStatus,
  BatchSettlePolicy,
  BatchStepExpectation,
  BatchStepAction,
  BrowserStateSnapshot
} from '../index'
const executionMode: PageAgentExecutionMode = 'fast'
const patch: PageAgentToolConfigPatch = { executionMode, maxStepsPerBatch: 25 }
const expect: BatchStepExpectation = { role: 'textbox', name: '名称' }
const step: BatchStep = { action: 'fill', index: 0, text: '', expect, settle: 'ready' }
const action: BatchStepAction = step.action
const policy: BatchSettlePolicy = 'smart'
const status: BatchStatus = 'completed'
const report: BatchStepReport = { id: 's1', action, status: 'succeeded', elapsedMs: 1 }
const summary: BatchExecutionSummary = {
  batchId: 'b1',
  status,
  totalSteps: 1,
  completedCount: 1,
  elapsedMs: 1,
  steps: [report],
  remainingStepIds: []
}
const snapshot: BrowserStateSnapshot = {
  kind: 'full',
  url: '',
  title: '',
  rev: 1,
  content: '',
  sessionId: 's1',
  batch: summary
}
void [patch, policy, snapshot]

const waitResult: string | undefined = snapshot.waitResult
void waitResult
