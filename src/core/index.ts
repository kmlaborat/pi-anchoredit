export { AnchorEditError, isAnchorEditError } from "./errors.ts";
export type { AnchorEditErrorCode } from "./errors.ts";
export { xxh3_64, xxh3_64Hex } from "./hash.ts";
export {
  findAll,
  matchAnchor,
  normalizeLineEndings,
  resolveMatch,
  verifyOffset,
} from "./matcher.ts";
export type {
  MatchRange,
  NormalizedData,
  ResolvedMatch,
} from "./matcher.ts";
export { read, write } from "./anchorscope.ts";
export type { ReadResult, WriteResult } from "./anchorscope.ts";
export { apply } from "./apply.ts";
export type { ApplyResult } from "./apply.ts";
