/** 全局 Prompt 标识符，与 src/prompts 下 .prompt.md 的 frontmatter id 一致。 */
export const PROMPT_IDS = {
  SYSTEM_AUTOMATION: 'strategy.automation',
  SYSTEM_DRAFT: 'strategy.draft',
  SYSTEM_EVALUATE: 'strategy.evaluate',
  SYSTEM_ASSIGN: 'strategy.assign',
  COMPANY_ASSISTANT: 'company.assistant',
  REVIEW_SUMMARIZE: 'review.summarize',
  RELEASE_NOTES: 'release.notes',
  RELEASE_PLAN: 'release.plan',
  SIP_IMPORT_SCREENSHOT: 'sip.import.screenshot',
  PORTFOLIO_LEDGER_IMPORT_SCREENSHOT: 'portfolio.ledger.import.screenshot',
} as const;

export type PromptId = (typeof PROMPT_IDS)[keyof typeof PROMPT_IDS];
