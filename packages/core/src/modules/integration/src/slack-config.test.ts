import { describe, expect, it } from 'bun:test';
import { testCoreConfig } from '../../../../test/config-fixture';
import { getMissingSlackEnvVars, getSlackInstallUrl } from './slack';

const fields = [
  ['clientId', 'SLACK_CLIENT_ID'], ['clientSecret', 'SLACK_CLIENT_SECRET'],
  ['oauthRedirectUrl', 'SLACK_OAUTH_REDIRECT_URL'], ['stateSecret', 'SLACK_STATE_SECRET'],
] as const;
const configured = { clientId: 'client', clientSecret: 'secret', oauthRedirectUrl: 'https://analytics.example/api/oauth/slack/callback', stateSecret: 'state' };
describe('Slack configuration diagnostics', () => {
  it('accepts a complete configuration', () => {
    expect(getMissingSlackEnvVars(testCoreConfig({ slack: configured }))).toEqual([]);
  });
  it.each(fields)('reports %s by its environment variable name', (field, envName) => {
    const config = testCoreConfig({ slack: { ...configured, [field]: undefined } });
    expect(getMissingSlackEnvVars(config)).toEqual([envName]);
    expect(getSlackInstallUrl({ config, integrationId: 'integration-1', organizationId: 'org-1', projectId: 'project-1' })).toBeNull();
  });
});
