// Independent signature format check. Test-only private keys never leave memory;
// no release key, dist file, user log or network service is needed.
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const [sdk, run] = process.argv.slice(2);
const home = resolve(import.meta.dirname, '../../.local/v130/transaction');
if (!run || !run.startsWith(join(home, 'runs') + '\\') || !/^[a-f0-9]{32}$/.test(run.split('\\').at(-1)))
  throw Error('Test directory expected');
mkdirSync(run);
const newKey = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const { publicKey, privateKey } = newKey();
const pub = join(run, 'fixture.der');
writeFileSync(pub, publicKey.export({type: 'spki', format: 'der'}), {flag: 'wx'});
function signed(bytes, key) {
  const marker = Buffer.from('SCLOG-UPDATE-V1');
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(bytes.length));
  const scope = Buffer.from('Walkersifolia/SC-Log-Analyzer\0win-x64\0SC-Log-Analyzer.exe');
  const sig = sign('sha256', Buffer.concat([scope, marker, size, bytes]), {key, dsaEncoding: 'ieee-p1363'});
  return Buffer.concat([bytes, sig, marker]);
}
for (const v of [1, 2]) {
  const out = join(run, `v${v}`), unsigned = join(run, `unsigned${v}`);
  execFileSync(sdk, ['publish', join(import.meta.dirname, 'Transaction.csproj'), '--disable-build-servers',
    '-c', 'Release', '--source', join(home, 'feed'), `-p:FixtureKey=${pub}`,
    `-p:BaseIntermediateOutputPath=${run}/obj${v}/`, `-p:BaseOutputPath=${run}/bin${v}/`,
    `-p:Version=${v}.0.0`, '-p:NuGetAudit=false', '-p:UseSharedCompilation=false', '-o', unsigned, '-v:q'],
    {stdio:'inherit', windowsHide:true});
  mkdirSync(out);
  const name = 'SC日志分析器.exe', data = readFileSync(join(unsigned, name));
  writeFileSync(join(out, name), signed(data, privateKey), {flag:'wx'});
  if (v === 2) writeFileSync(join(run, 'foreign-key.bin'), signed(data, newKey().privateKey), {flag:'wx'});
}
