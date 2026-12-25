/**
 * Minimal semantic-version range matcher for plugin protocol compatibility.
 *
 * Supported forms:
 * - exact: `0.2.0`
 * - caret: `^0.2.0`
 * - comparators: `>=0.2.0`, `>0.1.0`, `<=1.0.0`, `<1.0.0`
 * - conjunctions: `>=0.2.0 <1.0.0`
 *
 * @module @pshkv/bridge-plugin/version-range
 */

const SEMVER_REGEX = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

interface SemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

function parseSemVer(value: string): SemVer | undefined {
  const match = SEMVER_REGEX.exec(value);
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function compareSemVer(left: SemVer, right: SemVer): number {
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

function satisfiesComparator(version: SemVer, comparator: string): boolean {
  if (comparator.startsWith(">=")) {
    const bound = parseSemVer(comparator.slice(2));
    return bound !== undefined && compareSemVer(version, bound) >= 0;
  }
  if (comparator.startsWith("<=")) {
    const bound = parseSemVer(comparator.slice(2));
    return bound !== undefined && compareSemVer(version, bound) <= 0;
  }
  if (comparator.startsWith(">")) {
    const bound = parseSemVer(comparator.slice(1));
    return bound !== undefined && compareSemVer(version, bound) > 0;
  }
  if (comparator.startsWith("<")) {
    const bound = parseSemVer(comparator.slice(1));
    return bound !== undefined && compareSemVer(version, bound) < 0;
  }
  if (comparator.startsWith("^")) {
    const bound = parseSemVer(comparator.slice(1));
    if (!bound) return false;
    if (compareSemVer(version, bound) < 0) return false;
    if (bound.major === 0) {
      return version.major === 0 && version.minor === bound.minor;
    }
    return version.major === bound.major;
  }
  const exact = parseSemVer(comparator);
  return exact !== undefined && compareSemVer(version, exact) === 0;
}

/** Returns true when `version` satisfies every comparator in `range`. */
export function satisfiesVersionRange(version: string, range: string): boolean {
  const parsed = parseSemVer(version);
  if (!parsed) return false;
  const comparators = range.trim().split(/\s+/).filter((part) => part.length > 0);
  if (comparators.length === 0) return false;
  return comparators.every((comparator) => satisfiesComparator(parsed, comparator));
}

export function isValidVersionRange(range: string): boolean {
  const comparators = range.trim().split(/\s+/).filter((part) => part.length > 0);
  if (comparators.length === 0) return false;
  return comparators.every((comparator) => {
    if (comparator.startsWith(">=") || comparator.startsWith("<=")) {
      return parseSemVer(comparator.slice(2)) !== undefined;
    }
    if (comparator.startsWith(">") || comparator.startsWith("<") || comparator.startsWith("^")) {
      return parseSemVer(comparator.slice(1)) !== undefined;
    }
    return parseSemVer(comparator) !== undefined;
  });
}
