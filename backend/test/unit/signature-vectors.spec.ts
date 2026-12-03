import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildStringToSign, signRequest } from '../../src/partner/signature';

// Contract test: the API and every partner client (see clients/java, which reads this same file) check themselves against the
// same vectors, so a change to the signing scheme on either side fails CI instead of failing in production.
interface Vector {
  name: string;
  timestamp: string;
  method: string;
  path: string;
  body: string;
  idempotencyKey: string;
  stringToSign: string;
  signature: string;
}

const contract = JSON.parse(
  readFileSync(join(__dirname, '../contracts/partner-signature-vectors.json'), 'utf8'),
) as { secret: string; vectors: Vector[] };

describe('partner signature contract vectors', () => {
  it.each(contract.vectors.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    const stringToSign = buildStringToSign(vector.timestamp, vector.method, vector.path, vector.body, vector.idempotencyKey);

    expect(stringToSign).toBe(vector.stringToSign);
    expect(signRequest(contract.secret, stringToSign)).toBe(vector.signature);
  });
});
