import type { RequestHandler } from "express";
import { stripDangerousKeys } from "../../utils/sanitizeInput.js";

/**
 * Strips `$operators`, dotted keys and prototype-pollution keys from the body and the query string.
 *
 * Express 5 builds `req.query` again on every read, so cleaning the object that one read returns would change nothing for
 * the next read. The query is therefore cleaned once and pinned to the request as a plain property. `req.params` needs no
 * cleaning here: its keys are the names that the route declares, and the router has not filled it in yet at this point.
 */
export const inputSanitizer = (): RequestHandler => (req, _res, next) => {
  stripDangerousKeys(req.body);
  const query = req.query;
  stripDangerousKeys(query);
  Object.defineProperty(req, "query", { value: query, writable: true, configurable: true, enumerable: true });
  next();
};
