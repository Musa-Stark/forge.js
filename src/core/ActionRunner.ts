import { ConfigurationError, ErrorCode } from "../errors/index.js";
import type { EmailService } from "../email/EmailService.js";
import type { Action, ActionContext } from "../types/ActionHandler.js";
import type { Logger } from "../utils/Logger.js";

export const isCustomAction = (a: Action): a is Extract<Action, { customAction: unknown }> =>
  typeof a === "object" && a !== null && "customAction" in a && typeof (a as { customAction: unknown }).customAction === "function";

/** A body that a `before` action may return: a plain object, or an array for the bulk operation. */
const isBody = (value: unknown, operation: ActionContext["operation"]): boolean => {
  if (Array.isArray(value)) return operation === "createBulk";
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export const isEmailAction = (a: Action): a is Extract<Action, { emailAction: unknown }> =>
  typeof a === "object" && a !== null && "emailAction" in a && typeof (a as { emailAction: unknown }).emailAction === "object";

/**
 * Runs the `actions.before` / `actions.after` hooks of a route.
 *
 * - `before` actions run in order and may abort the request by throwing. A plain object that a `customAction` returns
 *   replaces `req.body` (an array does too, for `createBulk`), so the handler validates the body that the action
 *   returned, and the next action sees it.
 * - `after` actions run once the data is already saved, so a failing hook is
 *   logged instead of reporting a failure for work that actually succeeded.
 *   A `customAction` that returns a value replaces the response data.
 * - Every action is awaited (1.x let rejected promises escape and crash the process).
 */
export class ActionRunner {
  constructor(
    private readonly emails: EmailService,
    private readonly logger: Logger,
  ) {}

  /** Fail fast at startup if a hook has an unknown shape. */
  assertValid(actions: readonly Action[] | undefined, where: string): void {
    for (const action of actions ?? []) {
      if (!isCustomAction(action) && !isEmailAction(action)) {
        throw new ConfigurationError({
          message: `${where}: an action must be { customAction: fn } or { emailAction: {...} }.`,
          code: ErrorCode.CONFIGURATION_ERROR,
        });
      }
    }
  }

  /** Runs the `before` actions. A returned body replaces `req.body` at once, so a later action and the handler use it. */
  async runBefore(actions: readonly Action[] | undefined, context: ActionContext): Promise<void> {
    for (const action of actions ?? []) {
      const result = await this.execute(action, context);
      if (isBody(result, context.operation)) context.req.body = result;
    }
  }

  /** Returns the replacement response data, if any action produced one. */
  async runAfter(actions: readonly Action[] | undefined, context: ActionContext): Promise<unknown> {
    let replacement: unknown;
    for (const action of actions ?? []) {
      try {
        const result = await this.execute(action, { ...context, result: replacement ?? context.result });
        if (result !== undefined) replacement = result;
      } catch (error) {
        this.logger.error(`An 'after' action failed on ${context.model}/${context.operation}.`, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return replacement;
  }

  private async execute(action: Action, context: ActionContext): Promise<unknown> {
    if (isCustomAction(action)) return action.customAction(context);
    await this.emails.sendAction(action.emailAction, context);
    return undefined;
  }
}
