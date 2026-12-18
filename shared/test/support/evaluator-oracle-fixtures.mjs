/**
 * One deterministic, independently known-answer oracle shared by ordinary
 * record and live CTX2 drivers. These fixtures do not invoke the evaluator,
 * inspect its results, or import a test runner. Never fork their expectations
 * when adding another execution environment.
 */
// Xorshift32 avoids the low-bit alternation of the former LCG.
// Seed and explicit equality/zero/signed boundaries are stable.
const makeRng = (seed) => {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  };
};

export function* syntheticScalarRows() {
  const random = makeRng(0x04dd1ab7);
  for (let i = 0; i < 750; i++) {
    let a = (random() % 201) - 100;
    const b = (random() % 100) + 1;
    const flag = (random() & 1) === 1;
    if (i % 23 === 0) a = b;
    else if (i % 29 === 1) a = 0;
    else if (i % 31 === 2) a = -b;
    else if (i % 37 === 3) a = 100;
    const record = {
      a,
      b,
      flag,
      s: `s${random() % 1000}`,
      numericString: String(a),
      n: null,
      blank: undefined,
    };
    const cases = [
      ['a + b', a + b],
      ['a - b', a - b],
      ['a * b', a * b],
      ['a / b', a / b],
      ['a % b', a % b],
      ['a ** 2', a ** 2],
      ['a < b', a < b],
      ['a <= b', a <= b],
      ['a > b', a > b],
      ['a >= b', a >= b],
      ['a == b', a == b],
      ['a != b', a != b],
      ['a === b', a === b],
      ['a !== b', a !== b],
      ['a == numericString', true],
      ['a === numericString', false],
      ['a IN [b, a]', true],
      ['a IN [numericString]', false],
      ['a IN [b]', a === b],
      ['n ?? a', a],
      ['blank ?? b', b],
      ['flag ? a : b', flag ? a : b],
      ['flag && true', flag],
      ['flag || false', flag],
      ['-a', -a],
      ['+a', a],
      ['~a', ~a],
      ['a & b', a & b],
      ['a | b', a | b],
      ['a ^ b', a ^ b],
      ['a << 1', a << 1],
      ['a >> 1', a >> 1],
      ['a >>> 1', a >>> 1],
      ['s + a', record.s + a],
      ['a + s', a + record.s],
      ['a == n', false],
      ['n == blank', true],
      ['a === a', true],
      ['flag ? (a+b) : (a-b)', flag ? a + b : a - b],
    ];
    yield { i, record, cases };
  }
}

/** Legacy and CTX2 bind this SAME declared Enum catalogue and expectation matrix. */
export const enumCatalogueEntries = Object.freeze([
  ['v1', 'Active', 1],
  ['v2', 'Inactive', 2],
  ['v3', 'Paused', 3],
]);
const enumMap = { active: 1, inactive: 2, paused: 3 };

function equivalentForDeclaredStatus(a, b) {
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (typeof a === 'string' && typeof b === 'number') return enumMap[a.toLowerCase()] === b;
  if (typeof b === 'string' && typeof a === 'number') return enumMap[b.toLowerCase()] === a;
  return Object.is(a, b);
}

export const enumExpressions = [
  ['status === other', (s, o) => equivalentForDeclaredStatus(s, o)],
  ['status == other', (s, o) => equivalentForDeclaredStatus(s, o)],
  ['status != other', (s, o) => !equivalentForDeclaredStatus(s, o)],
  ['status !== other', (s, o) => !equivalentForDeclaredStatus(s, o)],
  ['other === status', (s, o) => equivalentForDeclaredStatus(s, o)],
  ['status IN [1,2,3]', (s) => [1, 2, 3].some((v) => equivalentForDeclaredStatus(s, v))],
  ['other IN [status, 7]', (s, o) => equivalentForDeclaredStatus(o, s) || o === 7],
  ['status IN [other]', (s, o) => equivalentForDeclaredStatus(s, o)],
  ['status === "ACTIVE"', (s) => equivalentForDeclaredStatus(s, 'ACTIVE')],
  ['status === 1', (s) => equivalentForDeclaredStatus(s, 1)],
];
export const enumStatusValues = [
  'Active',
  'ACTIVE',
  'Inactive',
  'paused',
  1,
  2,
  3,
  4,
  '1',
  'Unknown',
  null,
  undefined,
  false,
];
export const enumCandidates = [
  'Active',
  'ACTIVE',
  'inactive',
  1,
  2,
  3,
  4,
  7,
  '1',
  'Unknown',
  null,
  undefined,
  false,
];
