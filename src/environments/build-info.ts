export interface BuildInfo {
  buildNumber: string;
  commit: string;
  builtAt: string;
  displayFull: string;
  displayShort: string;
}

export const BUILD_INFO: BuildInfo = {
  buildNumber: 'local',
  commit: '1ed765a',
  builtAt: '01.12.2026 16:32',
  displayFull: 'Build local • 1ed765a • 01.12.2026 16:32',
  displayShort: '1ed765a'
};
