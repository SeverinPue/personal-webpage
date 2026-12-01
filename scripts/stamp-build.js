const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function getCommitSha() {
  const envSha = process.env.GITHUB_SHA;
  if (envSha && envSha.trim().length >= 7) {
    return envSha.trim().slice(0, 7);
  }
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'dev';
  }
}

function getZurichTimestamp() {
  try {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('de-CH', {
      timeZone: 'Europe/Zurich',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    return formatter.format(now).replace(',', '');
  } catch {
    return new Date().toISOString().slice(0, 16).replace('T', ' ');
  }
}

const runNumber = process.env.GITHUB_RUN_NUMBER ? `#${process.env.GITHUB_RUN_NUMBER.trim()}` : 'local';
const commit = getCommitSha();
const builtAt = getZurichTimestamp();
const displayFull = `Build ${runNumber} • ${commit} • ${builtAt}`;
const displayShort = runNumber !== 'local' ? `${runNumber} · ${commit}` : commit;

const content = `export interface BuildInfo {
  buildNumber: string;
  commit: string;
  builtAt: string;
  displayFull: string;
  displayShort: string;
}

export const BUILD_INFO: BuildInfo = {
  buildNumber: '${runNumber}',
  commit: '${commit}',
  builtAt: '${builtAt}',
  displayFull: '${displayFull}',
  displayShort: '${displayShort}'
};
`;

const targetPath = path.resolve(__dirname, '../src/environments/build-info.ts');
fs.writeFileSync(targetPath, content, 'utf8');
console.log(`[stamp-build] Updated ${targetPath}: ${displayFull}`);
