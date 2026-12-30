/**
 * Error model shared by the AnchorScope-compatible core.
 *
 * Display strings intentionally match the Rust reference implementation
 * (AnchorScope v2.0.0 / AnchorEdit v2) exactly, so callers and tests can
 * rely on stable error codes:
 *
 *   NO_MATCH, MULTIPLE_MATCHES, HASH_MISMATCH, INVALID_HASH_FORMAT,
 *   IO_ERROR: <detail>
 */

export type AnchorEditErrorCode =
  | "NO_MATCH"
  | "MULTIPLE_MATCHES"
  | "HASH_MISMATCH"
  | "INVALID_HASH_FORMAT"
  | "IO_ERROR";

export class AnchorEditError extends Error {
  readonly code: AnchorEditErrorCode;
  /** Detail suffix for IO_ERROR, e.g. "file not found". */
  readonly ioDetail: string | undefined;

  constructor(code: AnchorEditErrorCode, ioDetail?: string) {
    super(ioDetail !== undefined ? `IO_ERROR: ${ioDetail}` : code);
    this.name = "AnchorEditError";
    this.code = code;
    this.ioDetail = ioDetail;
  }

  static io(detail: string): AnchorEditError {
    return new AnchorEditError("IO_ERROR", detail);
  }

  static noMatch(): AnchorEditError {
    return new AnchorEditError("NO_MATCH");
  }

  static multipleMatches(): AnchorEditError {
    return new AnchorEditError("MULTIPLE_MATCHES");
  }

  static hashMismatch(): AnchorEditError {
    return new AnchorEditError("HASH_MISMATCH");
  }

  static invalidHashFormat(): AnchorEditError {
    return new AnchorEditError("INVALID_HASH_FORMAT");
  }
}

export function isAnchorEditError(value: unknown): value is AnchorEditError {
  return value instanceof AnchorEditError;
}
