import { randomInt } from "node:crypto";
import type { ForgeConfig, ResolvedMfaConfig } from "../config/ForgeConfig.js";
import {
  AppError, ConflictError, ErrorCode, TooManyRequestsError, UnauthorizedError, ValidationError, BadRequestError,
} from "../errors/index.js";
import { MFA_FACTOR_MODEL } from "../data/internalModels.js";
import type { DataSource, Doc, Repository } from "../data/Repository.js";
import type { CryptoVault, SealedValue } from "../security/CryptoVault.js";
import { safeEqual, sha256, type TokenService } from "../security/TokenService.js";
import { Totp } from "../security/Totp.js";

/** What a user types to prove the second factor: an authenticator code, or one of their recovery codes. */
export interface SecondFactorInput {
  code?: string | undefined;
  recoveryCode?: string | undefined;
}

export interface SetupResult {
  /** Base32 secret for manual entry. Shown once. */
  secret: string;
  /** `otpauth://` URI: render it as a QR code. */
  otpauthUrl: string;
  issuer: string;
}

const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I
const RECOVERY_LENGTH = 12;

/** Normalises what a person typed: case, spaces and dashes do not matter. */
const normaliseRecovery = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The changes to save when a code was right. `undefined` means the code was wrong. */
type Accepted = Record<string, unknown> | undefined;

/**
 * Authenticator-app (TOTP) second factor with recovery codes.
 *
 * - The secret is encrypted with the master key (it must be readable to check codes).
 * - A code works once: the accepted time step is stored and only newer steps are accepted.
 * - An attempt is counted **before** its code is looked at, and a right code forgives it afterwards. The account therefore lets
 *   through at most `maxAttempts` guesses per lock, however many requests arrive at once. Counting after the check would let
 *   every request that was already running look at its guess before the first one could lock the account.
 * - Every state change is a compare-and-set on `version`, so two simultaneous requests cannot both spend the same code, and
 *   none of them can count an attempt twice or lose one.
 */
export class MfaService {
  private readonly totp: Totp;

  constructor(
    private readonly config: ForgeConfig,
    private readonly data: DataSource,
    private readonly vault: CryptoVault,
    private readonly tokens: TokenService,
  ) {
    this.totp = new Totp({ window: this.settings.window });
  }

  private get settings(): ResolvedMfaConfig {
    return this.config.auth.mfa as ResolvedMfaConfig;
  }

  private get factors(): Repository {
    return this.data.repository(MFA_FACTOR_MODEL);
  }

  /**
   * How many times one request may look again after another request changed the account first. Each lap is lost to a request
   * that made progress, and after `maxAttempts` of them the account is locked, so this many laps always reach a verdict.
   */
  private get laps(): number {
    return this.settings.maxAttempts + 3;
  }

  async isEnabled(userId: string): Promise<boolean> {
    return Boolean((await this.factors.findOne({ owner: userId }))?.enabled);
  }

  async status(userId: string): Promise<{ enabled: boolean; recoveryCodesRemaining: number }> {
    const factor = await this.factors.findOne({ owner: userId }, { withSecrets: ["recoveryCodeHashes"] });
    return {
      enabled: Boolean(factor?.enabled),
      recoveryCodesRemaining: factor?.enabled ? ((factor.recoveryCodeHashes as string[] | undefined) ?? []).length : 0,
    };
  }

  /** Step 1: create a pending secret. Nothing is protected until {@link confirmSetup} succeeds. */
  async beginSetup(userId: string, account: string): Promise<SetupResult> {
    const secret = Totp.generateSecret();
    const pendingSecret = await this.vault.seal(secret);

    for (let lap = 0; lap < this.laps; lap++) {
      const existing = await this.factors.findOne({ owner: userId });
      if (existing?.enabled) {
        throw new ConflictError({ message: "Two-factor authentication is already enabled.", code: ErrorCode.MFA_ALREADY_ENABLED });
      }
      if (!existing) {
        await this.factors.create({ owner: userId, pendingSecret });
      } else if (!(await this.commit(existing, { pendingSecret }))) {
        continue; // changed meanwhile (a confirmation, or another setup): the new secret must be saved on top of that
      }
      return { secret, issuer: this.settings.issuer, otpauthUrl: this.totp.otpauthUrl({ secret, issuer: this.settings.issuer, account }) };
    }
    throw this.busy();
  }

  /** Step 2: the user proves their app works by entering a code. Activates the factor and returns the recovery codes (once). */
  async confirmSetup(userId: string, code: string): Promise<string[]> {
    let recovery: string[] = [];
    await this.attempt(userId, ["pendingSecret", "secret"], {
      require: (factor) => {
        if (factor?.enabled) {
          throw new ConflictError({ message: "Two-factor authentication is already enabled.", code: ErrorCode.MFA_ALREADY_ENABLED });
        }
        if (!factor?.pendingSecret) {
          throw new BadRequestError({ message: "Start the setup first.", code: ErrorCode.MFA_SETUP_REQUIRED });
        }
      },
      check: async (factor) => {
        const step = this.totp.verify(await this.vault.unseal(factor.pendingSecret as SealedValue), code);
        if (step === undefined) return undefined;
        // The codes of the check that wins are the ones that are returned: a check that is repeated replaces them.
        const fresh = this.newRecoveryCodes();
        recovery = fresh.codes;
        return { enabled: true, secret: factor.pendingSecret, pendingSecret: null, lastUsedStep: step, recoveryCodeHashes: fresh.hashes };
      },
    });
    return recovery;
  }

  /** Checks the second-factor step of a sign-in and returns the user it belongs to. */
  async verifyChallenge(mfaToken: string | undefined, input: SecondFactorInput): Promise<string> {
    const claims = this.tokens.verifyMfaChallenge(mfaToken);
    await this.verifySecondFactor(claims.sub, input);
    return claims.sub;
  }

  /**
   * Verifies a code or recovery code for a user whose factor is enabled. Throws on failure.
   *
   * @param alsoSave More changes to save in the same write that spends the code (used to replace the recovery codes).
   */
  async verifySecondFactor(userId: string, input: SecondFactorInput, alsoSave: () => Record<string, unknown> = () => ({})): Promise<void> {
    if (input.code === undefined && input.recoveryCode === undefined) {
      throw new ValidationError({ message: "Provide either 'code' or 'recoveryCode'.", code: ErrorCode.MFA_CODE_INVALID });
    }

    await this.attempt(userId, ["secret", "recoveryCodeHashes"], {
      require: (factor) => {
        if (!factor?.enabled || !factor.secret) {
          throw new ConflictError({ message: "Two-factor authentication is not enabled.", code: ErrorCode.MFA_NOT_ENABLED });
        }
      },
      check: async (factor) => {
        if (input.code !== undefined) {
          const step = this.totp.verify(await this.vault.unseal(factor.secret as SealedValue), input.code, { afterStep: factor.lastUsedStep as number });
          return step === undefined ? undefined : { lastUsedStep: step, ...alsoSave() };
        }

        const wanted = sha256(normaliseRecovery(input.recoveryCode as string));
        const hashes = (factor.recoveryCodeHashes as string[] | undefined) ?? [];
        // Compare against every stored hash (no early exit) so timing does not reveal how close a guess was.
        const index = hashes.reduce((found, hash, i) => (safeEqual(hash, wanted) ? i : found), -1);
        return index === -1 ? undefined : { recoveryCodeHashes: hashes.filter((_, i) => i !== index), ...alsoSave() };
      },
    });
  }

  /** Turns the second factor off (requires a valid code or recovery code). */
  async disable(userId: string, input: SecondFactorInput): Promise<void> {
    await this.verifySecondFactor(userId, input);
    await this.factors.deleteMany({ owner: userId });
  }

  /** Replaces all recovery codes with a fresh set (requires a valid code or recovery code). */
  async regenerateRecoveryCodes(userId: string, input: SecondFactorInput): Promise<string[]> {
    const { codes, hashes } = this.newRecoveryCodes();
    // The new set is saved by the write that spends the code, so no other request can slip a change in between.
    await this.verifySecondFactor(userId, input, () => ({ recoveryCodeHashes: hashes }));
    return codes;
  }

  // ── internals ────────────────────────────────────────────────────────────

  /**
   * One attempt at proving the factor.
   *
   * 1. Read the factor and refuse it if it is locked.
   * 2. Count the attempt (a compare-and-set). If another request changed the factor first, start again from what is there now.
   * 3. Look at the code. A wrong one is the end: the attempt is already counted, and the fifth locks the account.
   * 4. A right one forgives the attempt and saves what the code changes, in one more compare-and-set. If the factor was changed
   *    in between (possibly by a request that spent this very code), look at the code again against what is there now.
   */
  private async attempt(
    userId: string,
    secrets: string[],
    steps: {
      /** Throws when the factor is not in the state that this kind of attempt needs. */
      require: (factor: Doc | null) => void;
      /** Looks at the code against the factor, and gives what to save when it is right. */
      check: (factor: Doc) => Promise<Accepted>;
    },
  ): Promise<void> {
    const load = async (): Promise<Doc> => {
      const factor = await this.factors.findOne({ owner: userId }, { withSecrets: secrets });
      steps.require(factor);
      return factor as Doc;
    };
    const { maxAttempts } = this.settings;

    for (let lap = 0; lap < this.laps; lap++) {
      const factor = await load();
      this.assertNotLocked(factor);

      const failed = ((factor.failedAttempts as number | undefined) ?? 0) + 1;
      const locking = failed >= maxAttempts;
      const counted = { failedAttempts: locking ? 0 : failed, lockedUntil: locking ? this.settings.lockoutDuration.fromNow() : null };
      if (!(await this.commit(factor, counted))) continue;

      let base: Doc = { ...factor, ...counted, version: this.versionOf(factor) + 1 };
      let accepted = await steps.check(base);
      if (accepted === undefined) throw locking ? this.lockedNow() : this.wrong(maxAttempts - failed);

      for (let again = 0; ; again++) {
        if (await this.commit(base, { ...accepted, failedAttempts: 0, lockedUntil: null })) return;
        if (again >= this.laps) throw this.busy();
        base = await load();
        accepted = await steps.check(base);
        if (accepted === undefined) throw this.invalid(); // the code was spent, or the codes were replaced, in the meantime
      }
    }
    throw this.busy();
  }

  private versionOf(factor: Doc): number {
    return (factor.version as number | undefined) ?? 0;
  }

  /** Optimistic lock: applies `changes` only if nobody changed the factor since it was read. */
  private async commit(factor: Doc, changes: Record<string, unknown>): Promise<boolean> {
    const version = this.versionOf(factor);
    const updated = await this.factors.updateMany({ _id: factor._id, version }, { ...changes, version: version + 1 });
    return updated === 1;
  }

  private assertNotLocked(factor: Doc): void {
    const until = factor.lockedUntil ? new Date(factor.lockedUntil as string | Date).getTime() : 0;
    if (until > Date.now()) {
      const seconds = Math.ceil((until - Date.now()) / 1000);
      throw new TooManyRequestsError({
        message: "Too many wrong codes. Try again later.",
        code: ErrorCode.MFA_LOCKED,
        headers: { "Retry-After": String(seconds) },
        details: { retryAfterSeconds: seconds },
      });
    }
  }

  /** The answer to the wrong code that used up the last attempt. It has the same status and code as every later attempt during the lock. */
  private lockedNow(): AppError {
    const seconds = Math.ceil(this.settings.lockoutDuration.toSeconds());
    return new TooManyRequestsError({
      message: "Too many wrong codes. The second factor is locked for a while.",
      code: ErrorCode.MFA_LOCKED,
      headers: { "Retry-After": String(seconds) },
      details: { retryAfterSeconds: seconds },
    });
  }

  private wrong(attemptsLeft: number): UnauthorizedError {
    return new UnauthorizedError({ message: "The code is incorrect.", code: ErrorCode.MFA_CODE_INVALID, details: { attemptsLeft } });
  }

  private invalid(): UnauthorizedError {
    return new UnauthorizedError({ message: "The code is incorrect or was already used.", code: ErrorCode.MFA_CODE_INVALID });
  }

  /** Only reached when other requests keep changing the account faster than this one can follow. */
  private busy(): TooManyRequestsError {
    return new TooManyRequestsError({
      message: "Too many requests for this account at once. Try again in a moment.",
      code: ErrorCode.MFA_LOCKED,
      headers: { "Retry-After": "1" },
      details: { retryAfterSeconds: 1 },
    });
  }

  private newRecoveryCodes(): { codes: string[]; hashes: string[] } {
    const codes = Array.from({ length: this.settings.recoveryCodes }, () => {
      const raw = Array.from({ length: RECOVERY_LENGTH }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join("");
      return raw.match(/.{4}/g)!.join("-");
    });
    return { codes, hashes: codes.map((c) => sha256(normaliseRecovery(c))) };
  }
}
