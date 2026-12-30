/**
 * Pure-TypeScript implementation of the XXH3 64-bit hash (seed 0, default
 * secret), producing byte-identical results to the Rust `xxhash-rust`
 * crate (feature `xxh3`) used by AnchorScope v2.0.0 / AnchorEdit v2.
 *
 * Ported from the scalar (non-SIMD) reference implementation in
 * Cyan4973/xxHash (`xxhash.h`). All arithmetic is done with BigInt and
 * masked to 64 bits, mirroring the wrapping `xxh_u64` semantics of the
 * original. Only the unseeded `XXH3_64bits` entry point is provided,
 * which is all the AnchorScope protocol needs.
 *
 * Verified against golden vectors generated with `xxhash-rust` 0.8
 * (see tests/hash.test.ts).
 */

const MASK64 = (1n << 64n) - 1n;
const MASK32 = 0xffffffffn;

const PRIME32_1 = 0x9e3779b1n;
const PRIME32_2 = 0x85ebca77n;
const PRIME32_3 = 0xc2b2ae3dn;
const PRIME64_1 = 0x9e3779b185ebca87n;
const PRIME64_2 = 0xc2b2ae3d27d4eb4fn;
const PRIME64_3 = 0x165667b19e3779f9n;
const PRIME64_4 = 0x85ebca77c2b2ae63n;
const PRIME64_5 = 0x27d4eb2f165667c5n;

const PRIME_MX1 = 0x165667919e3779f9n;
const PRIME_MX2 = 0x9fb21c651e98df25n;

const STRIPE_LEN = 64;
const ACC_NB = 8;
const SECRET_CONSUME_RATE = 8;
const SECRET_SIZE_MIN = 136;
const MIDSIZE_MAX = 240;
const MIDSIZE_STARTOFFSET = 3;
const MIDSIZE_LASTOFFSET = 17;
const SECRET_MERGEACCS_START = 11;

/** Default XXH3 secret (192 bytes), from xxhash.h `XXH3_kSecret`. */
const SECRET: readonly number[] = [
  0xb8, 0xfe, 0x6c, 0x39, 0x23, 0xa4, 0x4b, 0xbe, 0x7c, 0x01, 0x81, 0x2c, 0xf7, 0x21, 0xad, 0x1c,
  0xde, 0xd4, 0x6d, 0xe9, 0x83, 0x90, 0x97, 0xdb, 0x72, 0x40, 0xa4, 0xa4, 0xb7, 0xb3, 0x67, 0x1f,
  0xcb, 0x79, 0xe6, 0x4e, 0xcc, 0xc0, 0xe5, 0x78, 0x82, 0x5a, 0xd0, 0x7d, 0xcc, 0xff, 0x72, 0x21,
  0xb8, 0x08, 0x46, 0x74, 0xf7, 0x43, 0x24, 0x8e, 0xe0, 0x35, 0x90, 0xe6, 0x81, 0x3a, 0x26, 0x4c,
  0x3c, 0x28, 0x52, 0xbb, 0x91, 0xc3, 0x00, 0xcb, 0x88, 0xd0, 0x65, 0x8b, 0x1b, 0x53, 0x2e, 0xa3,
  0x71, 0x64, 0x48, 0x97, 0xa2, 0x0d, 0xf9, 0x4e, 0x38, 0x19, 0xef, 0x46, 0xa9, 0xde, 0xac, 0xd8,
  0xa8, 0xfa, 0x76, 0x3f, 0xe3, 0x9c, 0x34, 0x3f, 0xf9, 0xdc, 0xbb, 0xc7, 0xc7, 0x0b, 0x4f, 0x1d,
  0x8a, 0x51, 0xe0, 0x4b, 0xcd, 0xb4, 0x59, 0x31, 0xc8, 0x9f, 0x7e, 0xc9, 0xd9, 0x78, 0x73, 0x64,
  0xea, 0xc5, 0xac, 0x83, 0x34, 0xd3, 0xeb, 0xc3, 0xc5, 0x81, 0xa0, 0xff, 0xfa, 0x13, 0x63, 0xeb,
  0x17, 0x0d, 0xdd, 0x51, 0xb7, 0xf0, 0xda, 0x49, 0xd3, 0x16, 0x55, 0x26, 0x29, 0xd4, 0x68, 0x9e,
  0x2b, 0x16, 0xbe, 0x58, 0x7d, 0x47, 0xa1, 0xfc, 0x8f, 0xf8, 0xb8, 0xd1, 0x7a, 0xd0, 0x31, 0xce,
  0x45, 0xcb, 0x3a, 0x8f, 0x95, 0x16, 0x04, 0x28, 0xaf, 0xd7, 0xfb, 0xca, 0xbb, 0x4b, 0x40, 0x7e,
];

// ---------------------------------------------------------------------------
// Low-level helpers
// ---------------------------------------------------------------------------

function readLE64(data: ArrayLike<number>, offset: number): bigint {
  let value = 0n;
  for (let i = 7; i >= 0; i--) {
    value = (value << 8n) | BigInt(data[offset + i]);
  }
  return value;
}

function readLE32(data: ArrayLike<number>, offset: number): bigint {
  return (
    BigInt(data[offset]) |
    (BigInt(data[offset + 1]) << 8n) |
    (BigInt(data[offset + 2]) << 16n) |
    (BigInt(data[offset + 3]) << 24n)
  );
}

function rotl64(value: bigint, shift: number): bigint {
  return ((value << BigInt(shift)) | (value >> BigInt(64 - shift))) & MASK64;
}

function swap64(value: bigint): bigint {
  let result = 0n;
  for (let i = 0; i < 8; i++) {
    result = (result << 8n) | ((value >> BigInt(i * 8)) & 0xffn);
  }
  return result;
}

function swap32(value: bigint): bigint {
  return (
    ((value & 0xffn) << 24n) |
    ((value >> 8n) & 0xffn << 16n) |
    ((value >> 16n) & 0xffn << 8n) |
    ((value >> 24n) & 0xffn)
  );
}

/** (low64 ^ high64) of the 128-bit product lhs * rhs. */
function mul128Fold64(lhs: bigint, rhs: bigint): bigint {
  const product = lhs * rhs;
  return (product & MASK64) ^ (product >> 64n);
}

function xorshift64(value: bigint, shift: number): bigint {
  return (value ^ (value >> BigInt(shift))) & MASK64;
}

function xxh64Avalanche(hash: bigint): bigint {
  hash = (hash ^ (hash >> 33n)) & MASK64;
  hash = (hash * PRIME64_2) & MASK64;
  hash = (hash ^ (hash >> 29n)) & MASK64;
  hash = (hash * PRIME64_3) & MASK64;
  hash = (hash ^ (hash >> 32n)) & MASK64;
  return hash;
}

function xxh3Avalanche(hash: bigint): bigint {
  hash = xorshift64(hash, 37);
  hash = (hash * PRIME_MX1) & MASK64;
  return xorshift64(hash, 32);
}

function xxh3Rrmxmx(hash: bigint, length: number): bigint {
  hash = (hash ^ rotl64(hash, 49) ^ rotl64(hash, 24)) & MASK64;
  hash = (hash * PRIME_MX2) & MASK64;
  hash = (hash ^ ((hash >> 35n) + BigInt(length))) & MASK64;
  hash = (hash * PRIME_MX2) & MASK64;
  return xorshift64(hash, 28);
}

/** XXH3_mix16B: fold a 16-byte input block keyed by a 16-byte secret slice. */
function mix16B(
  input: ArrayLike<number>,
  inputOffset: number,
  secretOffset: number,
  seed: bigint,
): bigint {
  const inputLo = readLE64(input, inputOffset);
  const inputHi = readLE64(input, inputOffset + 8);
  const keyLo = (readLE64(SECRET, secretOffset) + seed) & MASK64;
  const keyHi = (readLE64(SECRET, secretOffset + 8) - seed) & MASK64;
  return mul128Fold64(inputLo ^ keyLo, inputHi ^ keyHi);
}

// ---------------------------------------------------------------------------
// Short-input branches (seed is always 0 here, but kept as a parameter to
// mirror the reference structure).
// ---------------------------------------------------------------------------

function len1to3(input: ArrayLike<number>, length: number, seed: bigint): bigint {
  const c1 = BigInt(input[0]);
  const c2 = BigInt(input[length >> 1]);
  const c3 = BigInt(input[length - 1]);
  const combined = (c1 << 16n) | (c2 << 24n) | c3 | (BigInt(length) << 8n);
  const bitflip = ((readLE32(SECRET, 0) ^ readLE32(SECRET, 4)) + seed) & MASK64;
  return xxh64Avalanche(combined ^ bitflip);
}

function len4to8(input: ArrayLike<number>, length: number, seed: bigint): bigint {
  // seed ^= (xxh_u64)XXH_swap32((xxh_u32)seed) << 32
  seed = (seed ^ (swap32(seed & MASK32) << 32n)) & MASK64;
  const input1 = readLE32(input, 0);
  const input2 = readLE32(input, length - 4);
  const bitflip = (readLE64(SECRET, 8) ^ readLE64(SECRET, 16)) - seed;
  const input64 = input2 + (input1 << 32n);
  return xxh3Rrmxmx(input64 ^ (bitflip & MASK64), length);
}

function len9to16(input: ArrayLike<number>, length: number, seed: bigint): bigint {
  const bitflip1 = ((readLE64(SECRET, 24) ^ readLE64(SECRET, 32)) + seed) & MASK64;
  const bitflip2 = (readLE64(SECRET, 40) ^ readLE64(SECRET, 48)) - seed;
  const inputLo = readLE64(input, 0) ^ bitflip1;
  const inputHi = readLE64(input, length - 8) ^ (bitflip2 & MASK64);
  const acc =
    (BigInt(length) +
      swap64(inputLo) +
      inputHi +
      mul128Fold64(inputLo, inputHi)) &
    MASK64;
  return xxh3Avalanche(acc);
}

function len0to16(input: ArrayLike<number>, length: number, seed: bigint): bigint {
  if (length > 8) return len9to16(input, length, seed);
  if (length >= 4) return len4to8(input, length, seed);
  if (length !== 0) return len1to3(input, length, seed);
  return xxh64Avalanche(seed ^ (readLE64(SECRET, 56) ^ readLE64(SECRET, 64)));
}

function len17to128(input: ArrayLike<number>, length: number, seed: bigint): bigint {
  let acc = (BigInt(length) * PRIME64_1) & MASK64;
  if (length > 32) {
    if (length > 64) {
      if (length > 96) {
        acc = (acc + mix16B(input, 48, 96, seed)) & MASK64;
        acc = (acc + mix16B(input, length - 64, 112, seed)) & MASK64;
      }
      acc = (acc + mix16B(input, 32, 64, seed)) & MASK64;
      acc = (acc + mix16B(input, length - 48, 80, seed)) & MASK64;
    }
    acc = (acc + mix16B(input, 16, 32, seed)) & MASK64;
    acc = (acc + mix16B(input, length - 32, 48, seed)) & MASK64;
  }
  acc = (acc + mix16B(input, 0, 0, seed)) & MASK64;
  acc = (acc + mix16B(input, length - 16, 16, seed)) & MASK64;
  return xxh3Avalanche(acc);
}

function len129to240(input: ArrayLike<number>, length: number, seed: bigint): bigint {
  let acc = (BigInt(length) * PRIME64_1) & MASK64;
  let accEnd = 0n;
  const nbRounds = Math.floor(length / 16);
  for (let i = 0; i < 8; i++) {
    acc = (acc + mix16B(input, 16 * i, 16 * i, seed)) & MASK64;
  }
  accEnd = mix16B(
    input,
    length - 16,
    SECRET_SIZE_MIN - MIDSIZE_LASTOFFSET,
    seed,
  );
  acc = xxh3Avalanche(acc);
  for (let i = 8; i < nbRounds; i++) {
    accEnd = (accEnd + mix16B(input, 16 * i, 16 * (i - 8) + MIDSIZE_STARTOFFSET, seed)) & MASK64;
  }
  return xxh3Avalanche((acc + accEnd) & MASK64);
}

// ---------------------------------------------------------------------------
// Long-input path (> 240 bytes): stripe accumulation over the default
// 192-byte secret, using the scalar reference implementation.
// ---------------------------------------------------------------------------

function scalarRound(
  acc: bigint[],
  input: ArrayLike<number>,
  inputOffset: number,
  secretOffset: number,
  lane: number,
): void {
  const dataVal = readLE64(input, inputOffset + lane * 8);
  const dataKey = dataVal ^ readLE64(SECRET, secretOffset + lane * 8);
  acc[lane ^ 1] = (acc[lane ^ 1] + dataVal) & MASK64;
  // XXH_mult32to64_add64: (xxh_u32)data_key * (xxh_u32)(data_key >> 32) + acc
  const lo = BigInt(Number(dataKey & MASK32));
  const hi = BigInt(Number((dataKey >> 32n) & MASK32));
  acc[lane] = (lo * hi + acc[lane]) & MASK64;
}

function accumulate512(
  acc: bigint[],
  input: ArrayLike<number>,
  inputOffset: number,
  secretOffset: number,
): void {
  for (let lane = 0; lane < ACC_NB; lane++) {
    scalarRound(acc, input, inputOffset, secretOffset, lane);
  }
}

function accumulate(
  acc: bigint[],
  input: ArrayLike<number>,
  inputOffset: number,
  secretOffset: number,
  nbStripes: number,
): void {
  for (let n = 0; n < nbStripes; n++) {
    accumulate512(
      acc,
      input,
      inputOffset + n * STRIPE_LEN,
      secretOffset + n * SECRET_CONSUME_RATE,
    );
  }
}

function scrambleAcc(acc: bigint[], secretOffset: number): void {
  for (let lane = 0; lane < ACC_NB; lane++) {
    const key64 = readLE64(SECRET, secretOffset + lane * 8);
    let acc64 = xorshift64(acc[lane], 47);
    acc64 ^= key64;
    acc[lane] = (acc64 * PRIME32_1) & MASK64;
  }
}

function mix2Accs(acc: bigint[], pairIndex: number, secretOffset: number): bigint {
  return mul128Fold64(
    acc[pairIndex] ^ readLE64(SECRET, secretOffset),
    acc[pairIndex + 1] ^ readLE64(SECRET, secretOffset + 8),
  );
}

function mergeAccs(acc: bigint[], secretOffset: number, start: bigint): bigint {
  let result = start & MASK64;
  for (let i = 0; i < 4; i++) {
    result = (result + mix2Accs(acc, 2 * i, secretOffset + 16 * i)) & MASK64;
  }
  return xxh3Avalanche(result);
}

function hashLong(input: ArrayLike<number>, length: number): bigint {
  const acc: bigint[] = [
    PRIME32_3,
    PRIME64_1,
    PRIME64_2,
    PRIME64_3,
    PRIME64_4,
    PRIME32_2,
    PRIME64_5,
    PRIME32_1,
  ];
  const secretSize = SECRET.length; // 192
  const nbStripesPerBlock = (secretSize - STRIPE_LEN) / SECRET_CONSUME_RATE;
  const blockLen = STRIPE_LEN * nbStripesPerBlock;
  const nbBlocks = Math.floor((length - 1) / blockLen);

  for (let n = 0; n < nbBlocks; n++) {
    accumulate(acc, input, n * blockLen, 0, nbStripesPerBlock);
    scrambleAcc(acc, secretSize - STRIPE_LEN);
  }

  const nbStripes = Math.floor((length - 1 - blockLen * nbBlocks) / STRIPE_LEN);
  accumulate(acc, input, nbBlocks * blockLen, 0, nbStripes);
  accumulate512(
    acc,
    input,
    length - STRIPE_LEN,
    secretSize - STRIPE_LEN - 7, // XXH_SECRET_LASTACC_START
  );

  return mergeAccs(
    acc,
    SECRET_MERGEACCS_START,
    (BigInt(length) * PRIME64_1) & MASK64,
  );
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** XXH3 64-bit hash of `data` with seed 0 and the default secret. */
export function xxh3_64(data: ArrayLike<number>): bigint {
  const length = data.length;
  if (length <= 16) return len0to16(data, length, 0n);
  if (length <= 128) return len17to128(data, length, 0n);
  if (length <= MIDSIZE_MAX) return len129to240(data, length, 0n);
  return hashLong(data, length);
}

/** XXH3 64-bit hash as a 16-character lowercase hex string. */
export function xxh3_64Hex(data: ArrayLike<number>): string {
  return xxh3_64(data).toString(16).padStart(16, "0");
}
