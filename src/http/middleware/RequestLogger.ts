import type { RequestHandler } from "express";
import morgan from "morgan";
import type { Logger } from "../../utils/Logger.js";

/** Query parameters that carry a one-time secret or a credential, such as an OAuth `code`. */
const SENSITIVE_PARAMS = new Set(["code", "state", "token", "access_token", "refresh_token", "id_token", "otp", "password"]);

const nameOf = (raw: string): string => {
  try {
    return decodeURIComponent(raw.replace(/\+/g, " ")).toLowerCase();
  } catch {
    return raw.toLowerCase();
  }
};

/**
 * Replaces the value of every sensitive query parameter with `[redacted]`, so a request line can be kept in a log.
 * The callback of a social sign-in arrives as `?code=...&state=...`: a single-use code, but still not something to store.
 */
export const redactUrl = (url: string): string => {
  const start = url.indexOf("?");
  if (start === -1) return url;
  const query = url
    .slice(start + 1)
    .split("&")
    .map((pair) => {
      const equals = pair.indexOf("=");
      if (equals === -1) return pair;
      return SENSITIVE_PARAMS.has(nameOf(pair.slice(0, equals))) ? `${pair.slice(0, equals)}=[redacted]` : pair;
    })
    .join("&");
  return `${url.slice(0, start)}?${query}`;
};

morgan.token("safe-url", (req) => redactUrl((req as { originalUrl?: string }).originalUrl ?? req.url ?? ""));

/** One line per request in morgan's "tiny" layout, written to the Forge logger, with sensitive query values hidden. */
export const requestLogger = (logger: Logger): RequestHandler =>
  morgan(":method :safe-url :status :res[content-length] - :response-time ms", {
    stream: { write: (line) => logger.info(line.trim()) },
  });
