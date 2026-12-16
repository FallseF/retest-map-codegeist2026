export type ErrorCode =
  | 'NOT_SIGNED_IN'
  | 'INVALID_INPUT'
  | 'CASE_NOT_FOUND'
  | 'CASE_CHANGED'
  | 'CASE_TOO_LARGE'
  | 'CLEANUP_REQUIRED'
  | 'JIRA_UNAVAILABLE'
  | 'JIRA_NOT_AUTHORIZED'
  | 'JIRA_OUTCOME_UNKNOWN'
  | 'ISSUE_NOT_READABLE';

/** An expected failure whose message is safe to show to the user. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'AppError';
  }
}
